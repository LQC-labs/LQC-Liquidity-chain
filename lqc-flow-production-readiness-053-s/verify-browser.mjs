import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {fileURLToPath} from "node:url";

const prior=await readFile(new URL("../lqc-flow-production-readiness-049-e/verify-browser.mjs",import.meta.url),"utf8");
const marker='  for(const width of [1280,390])';
const end='  assert.deepEqual(blocked,[])';
assert.equal(prior.split(marker).length,2);
assert.equal(prior.split(end).length,2);
const encode=value=>JSON.stringify(value);
const fixture=await readFile(new URL("./browser-fixture.html",import.meta.url),"utf8");
const root=fileURLToPath(new URL("../",import.meta.url));
const cases=await readFile(new URL("./browser-cases.js",import.meta.url),"utf8");
let source=prior.slice(0,prior.indexOf(marker))+cases+prior.slice(prior.indexOf(end));
source=source.replace('const root = resolve(process.argv[2] ?? ".");','const root = '+encode(root)+';')
  .replace('const types = {',`for(const asset of ["lqc-flow-production-readiness-053-s/key-actions.mjs","lqc-flow-production-readiness-053-r/key-panel.mjs"])
    assets.add(asset);
    const types = {`)
  .replace('let file=null;','let file=pathname==="/053-s-fixture.html"?["text/html",Buffer.from('+encode(fixture)+')]:null;');
await import("data:text/javascript;base64,"+Buffer.from(source).toString("base64"));
