// 与 crates/api-contract 中的 Rust DTO 保持一致。
export interface HealthResponse {
  status: string;
  version: string;
}

export interface EchoRequest {
  message: string;
}

export interface EchoResponse {
  message: string;
}
