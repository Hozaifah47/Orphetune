// Run on a disposable Windows runner with the installed app's WebView2 debugging port.
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";

async function waitFor(read, description) {
  for (let i = 0; i < 90; i++) {
    const result = await read();
    if (result) return result;
    await sleep(500);
  }
  throw new Error("Timed out waiting for " + description);
}

const page = await waitFor(async () => {
  try {
    const pages = await (await fetch("http://127.0.0.1:19222/json/list")).json();
    return pages.find(p => p.type === "page" && /^https?:\/\/tauri\.localhost/.test(p.url));
  } catch { return null; }
}, "the installed player");

const socket = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
let id = 0;
async function evaluate(expression) {
  const request = ++id;
  const reply = new Promise(resolve => {
    function listener(event) {
      const data = JSON.parse(event.data);
      if (data.id !== request) return;
      socket.removeEventListener("message", listener);
      resolve(data);
    }
    socket.addEventListener("message", listener);
  });
  socket.send(JSON.stringify({id:request,method:"Runtime.evaluate",params:{expression,returnByValue:true,userGesture:true}}));
  const data = await reply;
  if (data.error || data.result.exceptionDetails) throw new Error(JSON.stringify(data));
  return data.result.result.value;
}
try {
  await waitFor(() => evaluate(`Array.from(document.querySelectorAll('button')).some(b => b.textContent.includes('FixtureSong'))`), "the scanned fixture");
  await evaluate(`document.querySelector('[aria-label="Play"]').click()`);
  const position = () => evaluate(`Number(document.querySelector('[aria-label="Playback position"]').getAttribute('aria-valuenow'))`);
  await waitFor(async () => await position() >= 2, "two seconds of local playback");
  await evaluate(`document.querySelector('[aria-label="Pause"]').click()`);
  await sleep(500);
  const paused = await position();
  await sleep(1250);
  assert.equal(await position(), paused);
  console.log("Installed Windows player advanced and paused at", paused, "seconds");
} catch (error) {
  console.error(await evaluate("document.body.innerText.slice(-1800)"));
  throw error;
} finally { socket.close(); }
