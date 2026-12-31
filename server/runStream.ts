import type { Response } from 'express'
import type { RunEvent } from '../shared/claude'

// One live reader. The journal contains only outgoing events, never request
// credentials. Reconnection never re-submits a prompt or repeats a decision.
export class RunStream {
  private seq = 0
  private lines: string[] = []
  private bytes = 0
  private reader?: Response
  private done = false
  private timer?: NodeJS.Timeout
  constructor(
    readonly project: string,
    private resumable: boolean,
    private abort: () => void,
  ) {}
  attach(res: Response, after = 0) {
    if (after > this.seq || after < this.seq - this.lines.length) return false
    clearTimeout(this.timer)
    const old = this.reader
    this.reader = res
    old?.end()
    res.on('close', () => {
      if (this.done || this.reader !== res) return
      this.reader = undefined
      if (!this.resumable) this.abort()
      else this.timer = setTimeout(this.abort, 15000).unref()
    })
    res.set('Content-Type', 'application/x-ndjson; charset=utf-8').flushHeaders()
    for (const line of this.lines.slice(after - (this.seq - this.lines.length))) res.write(line)
    if (this.done) res.end()
    return true
  }
  send(event: RunEvent) {
    if (this.done) return
    const line = JSON.stringify(this.resumable ? { ...event, seq: ++this.seq } : event) + '\n'
    if (this.resumable) {
      this.lines.push(line)
      this.bytes += Buffer.byteLength(line)
      while (this.bytes > 2_000_000 || this.lines.length > 6000)
        this.bytes -= Buffer.byteLength(this.lines.shift()!)
    }
    if (this.reader && !this.reader.destroyed && !this.reader.writableEnded) this.reader.write(line)
  }
  finish() {
    clearTimeout(this.timer)
    this.done = true
    this.reader?.end()
    this.reader = undefined
  }
}
