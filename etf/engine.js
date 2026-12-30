/* 在瀏覽器裡執行電腦版同一套 Python 計算程式（Pyodide）。

   py/library.json 是一行一個檔案的 [路徑, 原始碼]：用得到的 Python 標準函式庫，加上這個專案的 stocktrade.etf。
   由 tools/build_web.py 產生。這裡把它組成 Python 看得懂的程式庫，再啟動。 */
"use strict";
const Engine = (() => {
  let api = null;

  const crcTable = Array.from({ length: 256 }, (_, n) => {
    for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
    return n >>> 0;
  });
  function crc32(bytes) {
    let c = 0xffffffff;
    for (const b of bytes) c = crcTable[(c ^ b) & 255] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }

  /* 不壓縮的 zip：Python 可以直接從裡面 import */
  function pack(files) {
    const text = new TextEncoder(), parts = [], index = [];
    let offset = 0;
    for (const [path, source] of files) {
      const name = text.encode(path), body = text.encode(source);
      const common = new DataView(new ArrayBuffer(26));
      common.setUint16(0, 20, true);
      common.setUint16(8, 0x21, true); // 1980-01-01
      common.setUint32(10, crc32(body), true);
      common.setUint32(14, body.length, true);
      common.setUint32(18, body.length, true);
      common.setUint16(22, name.length, true);
      parts.push(new Uint8Array([80, 75, 3, 4]), new Uint8Array(common.buffer), name, body);
      const tail = new DataView(new ArrayBuffer(14));
      tail.setUint32(10, offset, true);
      index.push(new Uint8Array([80, 75, 1, 2, 20, 0]), new Uint8Array(common.buffer), new Uint8Array(tail.buffer), name);
      offset += 30 + name.length + body.length;
    }
    const size = index.reduce((sum, p) => sum + p.length, 0), end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true);
    end.setUint16(8, files.length, true);
    end.setUint16(10, files.length, true);
    end.setUint32(12, size, true);
    end.setUint32(16, offset, true);
    return new Blob([...parts, ...index, new Uint8Array(end.buffer)]);
  }

  function addScript(src) {
    return new Promise((resolve, reject) => {
      const tag = document.createElement("script");
      tag.src = src;
      tag.onload = resolve;
      tag.onerror = () => reject(new Error(`讀不到 ${src}`));
      document.head.append(tag);
    });
  }

  async function start(onProgress) {
    const sizes = await (await fetch("py/sizes.json")).json();
    const total = Object.values(sizes).reduce((a, b) => a + b, 0);
    let received = 0;
    const counted = async (path) => {
      const response = await fetch(path);
      if (!response.ok) throw new Error(`讀不到 ${path}（${response.status}）`);
      const reader = response.body.getReader();
      const stream = new ReadableStream({
        async pull(out) {
          const { done, value } = await reader.read();
          if (done) return out.close();
          received += value.length;
          onProgress(Math.min(received / total, 1));
          out.enqueue(value);
        },
      });
      return new Response(stream, { headers: { "Content-Type": response.headers.get("Content-Type") || "" } });
    };
    const [library, runtime] = await Promise.all([
      counted("py/library.json").then((r) => r.json()),
      counted("py/pyodide.asm.wasm").then((r) => r.arrayBuffer()),
      addScript("py/pyodide.js"),
    ]);
    const base = new URL("py/", location.href).href;
    const stdlib = URL.createObjectURL(pack(library));
    const realFetch = window.fetch;
    /* 執行檔上面已經下載好了（才有進度可以顯示），不要再抓一次 */
    window.fetch = (url, ...rest) => String(url).endsWith("pyodide.asm.wasm")
      ? Promise.resolve(new Response(runtime, { headers: { "Content-Type": "application/wasm" } }))
      : realFetch.call(window, url, ...rest);
    try {
      const py = await loadPyodide({ indexURL: base, stdLibURL: stdlib });
      py.runPython("from stocktrade.web import api");
      api = py.globals.get("api");
    } finally {
      window.fetch = realFetch;
      URL.revokeObjectURL(stdlib);
    }
  }

  return { start, ready: () => api !== null, call: (action, payload = {}) => JSON.parse(api.call(action, JSON.stringify(payload))) };
})();
