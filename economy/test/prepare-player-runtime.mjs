// Public, self-contained Java->real Node CLI regression fixture. Never reads a live/private catalogue.
import { cp, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildWorkspace, activateWorkspace } from '../src/operator.mjs';
const repository=path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const root=process.argv[2];
if (!root || !path.isAbsolute(root)) throw new Error('absolute test root required');
await mkdir(root,{mode:0o700});
await cp(path.join(repository,'economy/config'),path.join(root,'config'),{recursive:true});
const ids=new Set(['minecraft:shulker_box','minecraft:spawner']);
async function scan(dir) {
  for(const item of await readdir(dir,{withFileTypes:true})) {
    const file=path.join(dir,item.name);
    if(item.isDirectory())await scan(file);
    else if(item.name.endsWith('.json')) {
      const walk=value=>{
        if(typeof value==='string' && /^minecraft:[a-z0-9_./-]+$/u.test(value))ids.add(value);
        else if(value && typeof value==='object')Object.values(value).forEach(walk);
      };
      walk(JSON.parse(await readFile(file,'utf8')));
    }
  }
}
await scan(path.join(root,'config'));
await writeFile(path.join(root,'snapshot.json'),JSON.stringify({schemaVersion:1,items:[...ids].sort().map(id=>({id,tags:[]})),recipes:[],coverage:[]}),{mode:0o600});
const built=await buildWorkspace(root);await activateWorkspace(root,built.hash);
process.stdout.write('PUBLIC-PLAYER-RUNTIME-READY\n');
