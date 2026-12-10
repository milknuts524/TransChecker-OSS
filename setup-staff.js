import { hasStoredStaff } from './staff-store.js';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { digest, secret, staffFile } from './staff.js';
if (hasStoredStaff()) throw new Error('Staff settings are stored in SQLite. Use administrator account management.');
const path = staffFile instanceof URL ? fileURLToPath(staffFile) : staffFile;
const accounts = [['field-01','field'],['hq-01','hq']].map(([id,role]) => ({id,role,code:secret()}));
try {
  mkdirSync(dirname(path), {recursive:true});
  writeFileSync(path, JSON.stringify(accounts.map(({id,role,code}) => ({id,role,hash:digest(code)})),null,2)+'\n',{flag:'wx',mode:0o600});
  console.log('Store these initial login codes securely. They are shown only once.');
  for(const {id,code} of accounts) console.log(`${id}  ${code}`);
} catch(error) {if(error.code!=='EEXIST') throw error;console.error('Staff settings already exist.');process.exitCode=1;}
