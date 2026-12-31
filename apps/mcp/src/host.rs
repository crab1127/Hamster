//! 探活本机 HTTP 服务；必要时 detached 拉起桌面宿主（带 `--background`）。
//! 实现 [`hdm_mcp_core::ToolBackend`]。

use std::{
    env, fs,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    thread,
    time::{Duration, Instant},
};

use async_trait::async_trait;
use hdm_api_contract::{ASSET_BY_ID_PATH, HEALTH_PATH, LIBRARIES_PATH, SEARCH_PATH};
use hdm_mcp_core::ToolBackend;
use reqwest::blocking::Client;
use serde_json::{json, Value};

/// 与 `apps/server` / 浏览器扩展保持同一探测区间。
const PORT_START: u16 = 18321;
const PORT_ATTEMPTS: u16 = 11;

const HEALTH_TIMEOUT: Duration = Duration::from_secs(2);
const BOOT_TIMEOUT: Duration = Duration::from_secs(30);
const BOOT_POLL: Duration = Duration::from_millis(400);

pub struct HttpToolBackend {
    http: Client,
    base_url: String,
}

impl HttpToolBackend {
    /// 也可用 `HDM_API_BASE_URL` 指向已部署的远程/本机服务（此时不拉起桌面）。
    pub fn connect() -> Result<Self, String> {
        let http = Client::builder()
            .timeout(HEALTH_TIMEOUT)
            .build()
            .map_err(|e| e.to_string())?;

        if let Ok(base) = env::var("HDM_API_BASE_URL") {
            let base = base.trim().trim_end_matches('/').to_string();
            if !base.is_empty() {
                if !health_ok(&http, &base) {
                    return Err(format!("HDM_API_BASE_URL 不可达: {base}{HEALTH_PATH}"));
                }
                return Ok(Self {
                    http,
                    base_url: base,
                });
            }
        }

        if let Some(base) = probe(&http)? {
            return Ok(Self {
                http,
                base_url: base,
            });
        }

        if env::var_os("HDM_MCP_NO_AUTOSTART").is_some() {
            return Err(
                "本机仓鼠服务未启动，且已设置 HDM_MCP_NO_AUTOSTART，不会自动拉起"
                    .into(),
            );
        }

        let exe = resolve_desktop_exe()?;
        eprintln!("hdm-mcp: starting host {}", exe.display());
        spawn_background_host(&exe)?;

        let deadline = Instant::now() + BOOT_TIMEOUT;
        while Instant::now() < deadline {
            if let Some(base) = probe(&http)? {
                return Ok(Self {
                    http,
                    base_url: base,
                });
            }
            thread::sleep(BOOT_POLL);
        }

        Err(format!(
            "已启动 {}，但 {BOOT_TIMEOUT:?} 内未能连上 /api/health",
            exe.display()
        ))
    }

    fn get_json(&self, path: &str) -> Result<Value, String> {
        let url = format!("{}{path}", self.base_url.trim_end_matches('/'));
        let response = self.http.get(&url).send().map_err(|e| e.to_string())?;
        let status = response.status();
        let body = response.text().map_err(|e| e.to_string())?;
        if !status.is_success() {
            return Err(format!("GET {path} -> {status}: {body}"));
        }
        serde_json::from_str(&body).map_err(|e| e.to_string())
    }

    fn post_json(&self, path: &str, body: &Value) -> Result<Value, String> {
        let url = format!("{}{path}", self.base_url.trim_end_matches('/'));
        let response = self
            .http
            .post(&url)
            .json(body)
            .send()
            .map_err(|e| e.to_string())?;
        let status = response.status();
        let text = response.text().map_err(|e| e.to_string())?;
        if !status.is_success() {
            return Err(format!("POST {path} -> {status}: {text}"));
        }
        serde_json::from_str(&text).map_err(|e| e.to_string())
    }
}

#[async_trait]
impl ToolBackend for HttpToolBackend {
    async fn health(&self) -> Result<Value, String> {
        self.get_json(HEALTH_PATH)
    }

    async fn list_libraries(&self) -> Result<Value, String> {
        self.get_json(LIBRARIES_PATH)
    }

    async fn search_assets(
        &self,
        query: &str,
        library_id: Option<&str>,
        limit: u64,
    ) -> Result<Value, String> {
        let path = library_path(library_id, SEARCH_PATH);
        self.post_json(
            &path,
            &json!({
                "query": query,
                "page": 1,
                "page_size": limit
            }),
        )
    }

    async fn get_asset(&self, id: &str, library_id: Option<&str>) -> Result<Value, String> {
        let path = library_path(library_id, &ASSET_BY_ID_PATH.replace("{id}", id));
        self.get_json(&path)
    }
}

fn library_path(library_id: Option<&str>, path: &str) -> String {
    match library_id {
        Some(id) => format!("/{}{path}", urlencoding_lite(id)),
        None => path.to_string(),
    }
}

fn urlencoding_lite(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for b in raw.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(b as char);
            }
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

fn probe(http: &Client) -> Result<Option<String>, String> {
    if let Some(from_file) = read_server_url_file() {
        if health_ok(http, &from_file) {
            return Ok(Some(from_file));
        }
    }

    for port in PORT_START..PORT_START + PORT_ATTEMPTS {
        let base = format!("http://127.0.0.1:{port}");
        if health_ok(http, &base) {
            return Ok(Some(base));
        }
    }
    Ok(None)
}

fn health_ok(http: &Client, base: &str) -> bool {
    let url = format!("{}{HEALTH_PATH}", base.trim_end_matches('/'));
    http.get(&url)
        .send()
        .map(|r| r.status().is_success())
        .unwrap_or(false)
}

fn app_data_dir() -> Option<PathBuf> {
    if let Ok(appdata) = env::var("APPDATA") {
        return Some(PathBuf::from(appdata).join("mediaforge"));
    }
    if let Ok(home) = env::var("HOME") {
        let home = PathBuf::from(home);
        #[cfg(target_os = "macos")]
        {
            return Some(home.join("Library/Application Support/mediaforge"));
        }
        #[cfg(not(target_os = "macos"))]
        {
            if let Ok(data_home) = env::var("XDG_DATA_HOME") {
                return Some(PathBuf::from(data_home).join("mediaforge"));
            }
            return Some(home.join(".local/share/mediaforge"));
        }
    }
    Some(PathBuf::from(".mediaforge"))
}

fn read_server_url_file() -> Option<String> {
    let path = app_data_dir()?.join("server_url");
    let raw = fs::read_to_string(path).ok()?;
    let url = raw.trim();
    if url.starts_with("http://") || url.starts_with("https://") {
        Some(url.to_string())
    } else {
        None
    }
}

fn resolve_desktop_exe() -> Result<PathBuf, String> {
    if let Ok(explicit) = env::var("HDM_DESKTOP_EXE") {
        let path = PathBuf::from(explicit);
        if path.is_file() {
            return Ok(path);
        }
        return Err(format!(
            "HDM_DESKTOP_EXE 不是有效文件: {}",
            path.display()
        ));
    }

    let self_exe = env::current_exe().map_err(|e| e.to_string())?;
    let dir = self_exe
        .parent()
        .ok_or_else(|| "无法解析 hdm-mcp 所在目录".to_string())?;

    let candidates = [
        "Hamster.exe",
        "HDM Assets.exe",
        "hdm-assets.exe",
        "desktop.exe",
        "Hamster",
        "HDM Assets",
        "desktop",
    ];
    for name in candidates {
        let path = dir.join(name);
        if path.is_file() {
            return Ok(path);
        }
    }

    Err(format!(
        "未找到桌面宿主可执行文件（在 {} 旁查找）。可设置 HDM_DESKTOP_EXE",
        dir.display()
    ))
}

fn spawn_background_host(exe: &Path) -> Result<(), String> {
    let mut cmd = Command::new(exe);
    cmd.arg("--background")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());

    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NEW_PROCESS_GROUP: u32 = 0x00000200;
        const DETACHED_PROCESS: u32 = 0x00000008;
        cmd.creation_flags(CREATE_NEW_PROCESS_GROUP | DETACHED_PROCESS);
    }

    cmd.spawn().map_err(|e| format!("启动宿主失败: {e}"))?;
    Ok(())
}
