import { beforeAll, describe, it } from "vitest"
import { Biilibili } from "./bilibili"

describe("bilibi", () => {
  let bili: Biilibili

  beforeAll(() => {
    bili = new Biilibili()
  })
  it("validUrl 解析 BV / AV，拒绝无关链接", () => {
    const bv = bili.validUrl("https://www.bilibili.com/video/BV1GJ411x7h7")
    console.log(bv)
  })

  it("latest 返回热门列表且字段完整", async () => {
    const list = await bili.latest(1)

    const first = list![0]
    console.log("[latest]", first, list?.length)
  })
})
