/**
 * 请求限流：并发信号量 + 令牌桶。
 */

class Semaphore {
  private waiters: (() => void)[] = []
  private active = 0
  constructor(private readonly max: number) {}

  async acquire(): Promise<void> {
    if (this.active < this.max) {
      this.active++
      return
    }
    await new Promise<void>((resolve) => this.waiters.push(resolve))
  }

  release(): void {
    const next = this.waiters.shift()
    if (next) next()
    else this.active--
  }
}

class TokenBucket {
  private tokens: number
  private last: number
  constructor(
    private readonly capacity: number,
    private readonly rate: number
  ) {
    this.tokens = capacity
    this.last = Date.now()
  }
  async take(): Promise<void> {
    while (true) {
      const now = Date.now()
      const elapsed = (now - this.last) / 1000
      this.tokens = Math.min(this.capacity, this.tokens + elapsed * this.rate)
      this.last = now
      if (this.tokens >= 1) {
        this.tokens -= 1
        return
      }
      const waitMs = Math.max(
        1,
        Math.ceil(((1 - this.tokens) / this.rate) * 1000)
      )
      await new Promise((r) => setTimeout(r, waitMs))
    }
  }
}

export class RateLimiter {
  private readonly sem: Semaphore
  private readonly bucket: TokenBucket
  constructor(opts: { maxConcurrent: number; qps: number }) {
    const max = Math.max(1, Math.floor(opts.maxConcurrent))
    const qps = Math.max(0.1, opts.qps)
    this.sem = new Semaphore(max)
    this.bucket = new TokenBucket(Math.max(1, Math.ceil(qps)), qps)
  }
  async acquire() {
    await this.sem.acquire()
    await this.bucket.take()
  }
  release() {
    this.sem.release()
  }
}
