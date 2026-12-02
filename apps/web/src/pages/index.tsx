import { useEffect, useState } from "react";
import { Button } from "@hdm/ui/components/button";
import { api } from "@/api/client";

export default function Index() {
  const [health, setHealth] = useState("检测中...");
  const [echo, setEcho] = useState("");

  useEffect(() => {
    api
      .health()
      .then((result) => setHealth(`${result.status} · v${result.version}`))
      .catch((error: Error) => setHealth(`请求失败：${error.message}`));
  }, []);

  return (
    <div className="p-10">
      <h1 className="text-xl font-bold">HDM Assets</h1>
      <p className="mt-2">服务端状态：{health}</p>
      <Button
        className="mt-4"
        onClick={() =>
          api
            .echo("hello from web")
            .then((result) => setEcho(result.message))
            .catch((error: Error) => setEcho(error.message))
        }
      >
        发送 Echo
      </Button>
      {echo && <p className="mt-2">Echo: {echo}</p>}
    </div>
  );
}
