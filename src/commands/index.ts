import type { Command } from '../types/command.js';
import { acp } from './acp.js';
import { crawl } from './crawl.js';
import { harvest } from './harvest.js';
import { ignore } from './ignore.js';
import { stray } from './stray.js';
import { unhooked } from './unhooked.js';
import { watch } from './watch.js';

// Every function exposed by the CLI. Adding one: create src/commands/<name>.ts
// with defineCommand(), then list it here.
export const commands: readonly Command[] = [
  crawl,
  ignore,
  acp,
  stray,
  unhooked,
  watch,
  harvest,
];
