/**
 * The package is "type": "module", so Node would read dist/cjs/*.js as ES
 * modules. A package.json next to them says they are CommonJS.
 */
import { writeFileSync } from 'node:fs';

writeFileSync(new URL('../dist/cjs/package.json', import.meta.url), '{\n  "type": "commonjs"\n}\n');
