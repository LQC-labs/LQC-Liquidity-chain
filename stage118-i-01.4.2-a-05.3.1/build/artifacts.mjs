// SPDX-License-Identifier: MIT
import fs from 'node:fs';
import {syncBuiltinESMExports} from 'node:module';
import {fileURLToPath, pathToFileURL} from 'node:url';

const routes = [
  ['../a05-4-3/out/', './.generated/vault/'],
  ['../candidate/stage118-g-02/out-regression/', './.generated/fixtures/'],
].map(([from, to])=>[new URL(from,import.meta.url).href,new URL(to,import.meta.url)]);

const read = fs.readFileSync;
fs.readFileSync = function readBuildArtifact(path,...args) {
  const url = path instanceof URL ? path :
    typeof path === 'string' && path.startsWith('/') ? pathToFileURL(path) : null;
  if (url?.protocol === 'file:') {
    for (const [from,to] of routes) {
      if (url.href.startsWith(from)) {
        const name=url.href.slice(from.length);
        if (!/^[\w.-]+\.sol\/[\w.-]+\.json$/.test(name)) throw Error('Invalid build artifact path');
        return read.call(fs,fileURLToPath(new URL(name,to)),...args);
      }
    }
  }
  return read.call(fs,path,...args);
};
syncBuiltinESMExports();
