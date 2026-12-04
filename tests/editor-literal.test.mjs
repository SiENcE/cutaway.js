// The editor's reading and writing of a game's data as written (src/editor-literal.js), in Node: a call found in the code
// and not in a comment, of two the one nearest the line the game names; objects with a spread refused where their keys
// come from it; a file with CRLF keeps it, and a step taken out takes its line.
import { readFileSync } from "node:fs";
import vm from "node:vm";

export default function (t) {
  const ctx = vm.createContext({ console, Math, JSON });
  vm.runInContext(readFileSync("src/core.js", "utf8"), ctx);
  vm.runInContext("Cutaway.editor = { modules: {} };", ctx);
  vm.runInContext(readFileSync("src/editor-literal.js", "utf8"), ctx);
  const L = vm.runInContext("Cutaway.editor.modules.literal", ctx);
  const re = /Cutaway\.moment\s*\(\s*"bell"/;

  // a copy in a comment or a string isn't the call; of two, the one nearest the line
  const commented = `// Cutaway.moment("bell", { from: "19:00" })\nconst s = 'Cutaway.moment("bell"';\nCutaway.moment("bell", { from: "22:30" });\n`;
  const at = L.findCode(commented, re, 1);
  t.ok("literal: a call commented out or in a string isn't found, the one in the code is", at >= 0 && L.lineOf(commented, at) === 3, String(at >= 0 ? L.lineOf(commented, at) : at));
  const twice = `Cutaway.moment("bell", { from: "19:00" });\n\n\n\nCutaway.moment("bell", { from: "22:30" });\n`;
  t.ok("literal: of two calls, the one nearest the line the game names", L.lineOf(twice, L.findCode(twice, re, 5)) === 5 && L.lineOf(twice, L.findCode(twice, re, 1)) === 1);

  // an object with a spread: a key taken out would come back from it (and with the key first, the object became {})
  const spread = `const x = { from: "20:00", ...BASE };`, o = L.value(spread, spread.indexOf("{"));
  t.ok("literal: removeKey refuses an object with a spread", L.removeKey(spread, o, "from") === null);
  const plain = `const x = { from: "20:00", to: "21:00" };`, po = L.value(plain, plain.indexOf("{"));
  t.ok("literal: removeKey still takes a key out of a plain object", L.removeKey(plain, po, "from") === `const x = { to: "21:00" };`);

  // a step whose changed value comes from a spread: refused (it wrote nothing and said it had)
  const steps = `const S = [\n  { ...BASE, wait: false },\n];`, arr = L.value(steps, steps.indexOf("["));
  const r = L.replaceList(steps, arr, [{ music: "x", wait: false }], [{ music: "y", wait: false }], (txt) => L.value(txt, txt.indexOf("[")));
  t.ok("literal: a value changed that a spread gives is refused, not taken as done", "why" in r, JSON.stringify(r));

  // CRLF: what is put in has the file's line ends; a step taken out takes its line and its comment
  const crlf = `const S = [\r\n  { wait: 100 },   // first\r\n  { wait: 200 },\r\n];\r\n`, ca = L.value(crlf, crlf.indexOf("["));
  const added = L.replaceList(crlf, ca, [{ wait: 100 }, { wait: 200 }], [{ wait: 100 }, { wait: 200 }, { wait: 300 }], (txt) => L.value(txt, txt.indexOf("[")));
  t.ok("literal: a step put into a CRLF file ends its line with CRLF", "text" in added && !/[^\r]\n/.test(added.text) && added.text.includes("{ wait: 300 }"), JSON.stringify(added));
  const taken = L.replaceList(crlf, ca, [{ wait: 100 }, { wait: 200 }], [{ wait: 200 }], (txt) => L.value(txt, txt.indexOf("[")));
  t.ok("literal: a step taken out of a CRLF file takes its line and its comment", "text" in taken && taken.text === `const S = [\r\n  { wait: 200 },\r\n];\r\n`, JSON.stringify(taken));
}
