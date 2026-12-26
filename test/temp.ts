import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// node --test runs each file in its own process, so this gives every file one temp root to remove.
const root = mkdtempSync(join(tmpdir(), 'byakugan-test-'));
process.env.TMPDIR = root;
process.on('exit', () => rmSync(root, { recursive: true, force: true }));
