// The Worker's entry. PushDrain is reached only through the SELF service binding, never
// from the internet; each call is its own request with its own limits.
import { WorkerEntrypoint } from 'cloudflare:workers';
import worker from './worker.mjs';
import { drainOutbox } from './notify.mjs';

export class PushDrain extends WorkerEntrypoint {
  async drain() { return drainOutbox(this.env); }
}

export default worker;
