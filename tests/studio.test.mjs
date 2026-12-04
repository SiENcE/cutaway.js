// The studio server (tools/studio.mjs) on a throwaway game folder: it serves the page, wants its token,
// reads and writes only inside the folders the game allows, lists folders and runs the game's tasks.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync, symlinkSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { studio, winArg } from "../tools/studio.mjs";
import { spawnSync } from "node:child_process";

export default async function (t) {
  const dir = mkdtempSync(join(tmpdir(), "cutaway-studio-"));
  writeFileSync(join(dir, "index.html"), "<!doctype html><title>game</title>");
  mkdirSync(join(dir, "game"));
  writeFileSync(join(dir, "game", "a.js"), "// a");
  writeFileSync(join(dir, "studio.json"), JSON.stringify({ write: ["game"], tasks: { hello: ["node", "-e", "console.log(6 * 7)"], echo: ["node", "-e", "console.log(process.argv[1])", "{room}"],
    // through cmd on Windows: an argument with an & stays one; a task that outlives its time goes with what it started
    amp: ["cmd", "/c", "echo", "a&b c"], late: ["cmd", "/c", "node", "late.js"] } }));
  writeFileSync(join(dir, "late.js"), "setTimeout(() => require('fs').writeFileSync('late.txt', 'x'), 4000);");
  // a junction (a link to a folder) inside a writable folder, leading out of the game's folder
  const away = mkdtempSync(join(tmpdir(), "cutaway-away-"));
  let linked = true;
  try { symlinkSync(away, join(dir, "game", "out"), "junction"); } catch { linked = false; }
  const s = await studio(join(dir, "index.html"), { quiet: true }).start(0);
  const call = (path, o = {}) => fetch(s.url + "__studio/" + path, { ...o, headers: { "x-studio-token": s.token, ...(o.headers ?? {}) } });
  try {
    t.ok("studio: serves the game", (await (await fetch(s.url)).text()).includes("<title>game"));
    t.ok("studio: no token, no access", (await fetch(s.url + "__studio/config")).status === 403);
    const cfg = await (await call("config")).json();
    t.ok("studio: config with the defaults", cfg.page === "index.html" && cfg.layers.room === "game/rooms/{id}.geo.js" && cfg.write[0] === "game");
    t.ok("studio: writes inside an allowed folder", (await call("write?path=game/rooms/b.geo.js", { method: "PUT", body: "// b" })).ok && readFileSync(join(dir, "game", "rooms", "b.geo.js"), "utf8") === "// b");
    const refused = await Promise.all(["../evil.js", "index.html", "art/x.js", "game/x.exe", "/etc/passwd"].map(async (p) => (await call("write?path=" + encodeURIComponent(p), { method: "PUT", body: "x" })).status));
    if (linked) {
      const via = (await call("write?path=game/out/evil.js", { method: "PUT", body: "x" })).status, read = (await call("read?path=game/out/x.js")).status;
      t.ok("studio: a junction out of the folder is outside it: no write, no read", via === 403 && !existsSync(join(away, "evil.js")) && read === 404, `${via} ${read}`);
    }
    // another host's name in the request (a page whose name points here: DNS rebinding) gets nothing
    const port = new URL(s.url).port;
    const foreign = await new Promise((ok) => request({ host: "127.0.0.1", port, path: "/", headers: { host: `evil.example:${port}` } }, (res) => { res.resume(); ok(res.statusCode); }).end());
    const own = await new Promise((ok) => request({ host: "127.0.0.1", port, path: "/", headers: { host: `localhost:${port}` } }, (res) => { res.resume(); ok(res.statusCode); }).end());
    t.ok("studio: a request naming another host is refused, localhost served", foreign === 403 && own === 200, `${foreign} ${own}`);
    t.ok("studio: refuses to write elsewhere", refused.every((c) => c === 403) && !existsSync(join(dir, "..", "evil.js")), refused.join(" "));
    writeFileSync(join(dir, "game", "gone.png"), "x");
    const removed = (await call("remove?path=game/gone.png", { method: "DELETE" })).status;
    const notThere = (await call("remove?path=game/gone.png", { method: "DELETE" })).status;
    const outside = await Promise.all(["index.html", "../evil.js", "studio.json", "game/a.exe"].map(async (p) => (await call("remove?path=" + encodeURIComponent(p), { method: "DELETE" })).status));
    t.ok("studio: removes a file where it may write, nowhere else", removed === 200 && !existsSync(join(dir, "game", "gone.png")) && notThere === 404
      && outside.every((c) => c === 403) && existsSync(join(dir, "index.html")) && existsSync(join(dir, "studio.json")), [removed, notThere, ...outside].join(" "));
    t.ok("studio: the palette list (empty by default)", Array.isArray(cfg.palette) && cfg.palette.length === 0);
    t.ok("studio: reads", (await (await call("read?path=game/a.js")).text()) === "// a" && (await call("read?path=../x")).status === 404);
    const list = await (await call("list?dir=game")).json();
    t.ok("studio: lists a folder", list.some((e) => e.name === "rooms" && e.dir) && list.some((e) => e.name === "a.js"));
    const r = await (await call("run?task=hello", { method: "POST" })).json();
    t.ok("studio: runs a task", r.code === 0 && r.output.trim() === "42", JSON.stringify(r));
    t.ok("studio: unknown tasks are refused", (await call("run?task=rm", { method: "POST" })).status === 404);
    // the address the studio opens keeps its token on Windows: cmd would end the command at its &
    const url = "http://127.0.0.1:7400/index.html?edit&studio=abc123";
    const echoed = process.platform === "win32" ? spawnSync("cmd", ["/c", "echo", winArg(url)], { encoding: "utf8" }).stdout.trim() : winArg(url).replace(/\^/g, "");
    t.ok("studio: the address opened on Windows keeps its token (& escaped for cmd)", echoed === url, echoed);
    // a task's {name} parts are filled by the editor, with plain names only
    const v = await (await call("run?task=echo&vars=" + encodeURIComponent(JSON.stringify({ room: "kessel_lobby" })), { method: "POST" })).json();
    t.ok("studio: a task's {room} filled in", v.code === 0 && v.output.trim() === "kessel_lobby", JSON.stringify(v));
    const bad = await Promise.all(["../x", "a b", "x;rm", "$(y)"].map(async (room) => (await call("run?task=echo&vars=" + encodeURIComponent(JSON.stringify({ room })), { method: "POST" })).status));
    t.ok("studio: refuses what isn't a plain name, and a part left unfilled", bad.every((c) => c === 400) && (await call("run?task=echo", { method: "POST" })).status === 400, bad.join(" "));
    if (process.platform === "win32") {
      const amp = await (await call("run?task=amp", { method: "POST" })).json();
      t.ok("studio: on Windows a task's argument with & and a space stays one (quoted for cmd)", amp.code === 0 && amp.output.includes("a&b c"), JSON.stringify(amp));
      // a task past its time: what it started goes with it (taskkill /T); on its own the shell went and its child ran on
      const s2 = await studio(join(dir, "index.html"), { quiet: true, taskMs: 800 }).start(0);
      await fetch(s2.url + "__studio/run?task=late", { method: "POST", headers: { "x-studio-token": s2.token } });
      await new Promise((r) => setTimeout(r, 5000));
      s2.close();
      t.ok("studio: a task past its time is ended with its children", !existsSync(join(dir, "late.txt")));
    }
  } finally {
    s.close();
    rmSync(dir, { recursive: true, force: true });
    rmSync(away, { recursive: true, force: true });
  }
}
