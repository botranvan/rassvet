// A tiny WebMKS-like console: a WebSocket (subprotocol "binary") speaking RFB 3.8 without a
// password, whose screen is a text login prompt that echoes what is typed. The screen is drawn
// by Chromium (Playwright), as for the console screenshot.

import { createHash } from "node:crypto";
import { createRequire } from "node:module";

const W = 800;
const H = 600;

/** One binary (or `op`) WebSocket frame from the server. */
function frame(data, op = 2) {
  const n = data.length;
  const head = n < 126 ? Buffer.from([0x80 | op, n]) : n < 65536 ? Buffer.from([0x80 | op, 126, n >> 8, n & 255]) : Buffer.alloc(10);
  if (n >= 65536) {
    head[0] = 0x80 | op;
    head[1] = 127;
    head.writeBigUInt64BE(BigInt(n), 2);
  }
  return Buffer.concat([head, data]);
}

async function screen(lines) {
  const { chromium } = createRequire(import.meta.url)("playwright");
  const browser = await chromium.launch();
  const page = await browser.newPage();
  return {
    close: () => browser.close(),
    /** RGBX pixels of the lines plus what was typed. */
    draw: async (typed) =>
      Buffer.from(
        await page.evaluate(
          ([w, h, text]) => {
            const c = Object.assign(document.createElement("canvas"), { width: w, height: h });
            const g = c.getContext("2d");
            g.fillRect(0, 0, w, h);
            g.fillStyle = "#c8c8c8";
            g.font = "16px 'DejaVu Sans Mono', monospace";
            text.forEach((t, i) => g.fillText(t, 6, 24 + i * 20));
            const d = g.getImageData(0, 0, w, h).data;
            let s = "";
            for (let i = 0; i < d.length; i += 8192) s += String.fromCharCode(...d.subarray(i, i + 8192));
            return btoa(s);
          },
          [W, H, [...lines.slice(0, -1), `${lines.at(-1)}${typed}_`]],
        ),
        "base64",
      ),
  };
}

/** Takes over an `upgrade` request: the console of a VM showing `lines`. */
export async function serveConsole(req, socket, lines) {
  const accept = createHash("sha1").update(`${req.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\nSec-WebSocket-Protocol: binary\r\n\r\n`);
  const send = (...bytes) => socket.writable && socket.write(frame(Buffer.concat(bytes.map((b) => Buffer.from(b)))));

  let raw = Buffer.alloc(0); // WebSocket bytes
  let rfb = Buffer.alloc(0); // RFB bytes
  let wake = () => {};
  let ended = false;
  const end = () => ((ended = true), wake());
  socket.on("close", end);
  socket.on("error", end);
  socket.on("data", (d) => {
    raw = Buffer.concat([raw, d]);
    while (raw.length >= 6) {
      const op = raw[0] & 15;
      let n = raw[1] & 127;
      let at = 2;
      if (n === 126) (n = raw.readUInt16BE(2)), (at = 4);
      else if (n === 127) (n = Number(raw.readBigUInt64BE(2))), (at = 10);
      if (raw.length < at + 4 + n) break;
      const mask = raw.subarray(at, at + 4);
      const data = Buffer.from(raw.subarray(at + 4, at + 4 + n)).map((b, i) => b ^ mask[i & 3]);
      raw = raw.subarray(at + 4 + n);
      if (op === 8) return socket.end(frame(data, 8));
      if (op === 2 || op === 0) rfb = Buffer.concat([rfb, data]);
    }
    wake();
  });
  const read = async (n) => {
    while (rfb.length < n) {
      if (ended) throw new Error("closed");
      await new Promise((r) => (wake = r));
    }
    const out = rfb.subarray(0, n);
    rfb = rfb.subarray(n);
    return out;
  };

  const u16 = (n) => [n >> 8, n & 255];
  const s = await screen(lines);
  try {
    send(Buffer.from("RFB 003.008\n"));
    await read(12);
    send([1, 1]); // one security type: None
    await read(1);
    send([0, 0, 0, 0]);
    await read(1); // shared
    const name = Buffer.from("mock console");
    send(u16(W), u16(H), [32, 24, 0, 1, 0, 255, 0, 255, 0, 255, 0, 8, 16, 0, 0, 0], [0, 0, 0, name.length], name);
    let typed = "";
    let dirty = true;
    let wanted = false;
    for (;;) {
      const type = (await read(1))[0];
      if (type === 0) await read(19);
      else if (type === 2) await read((await read(3)).readUInt16BE(1) * 4);
      else if (type === 3) {
        if ((await read(9))[0] === 0) dirty = true;
        wanted = true;
      } else if (type === 4) {
        const k = await read(7);
        const sym = k.readUInt32BE(3);
        if (k[0]) {
          if (sym === 0xff08) typed = typed.slice(0, -1);
          else if (sym === 0xff0d) typed = "";
          else if (sym >= 32 && sym < 127) typed += String.fromCharCode(sym);
          dirty = true;
        }
      } else if (type === 5) await read(5);
      else if (type === 6) await read((await read(7)).readUInt32BE(3));
      else throw new Error(`RFB message ${type}`);
      if (dirty && wanted && rfb.length === 0) {
        dirty = wanted = false;
        send([0, 0, 0, 1], [0, 0, 0, 0], u16(W), u16(H), [0, 0, 0, 0], await s.draw(typed));
      }
    }
  } catch (e) {
    if (e.message !== "closed") console.error("console:", e.message);
  } finally {
    socket.destroy();
    await s.close();
  }
}
