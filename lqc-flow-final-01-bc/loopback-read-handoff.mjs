import { request as nodeRequest } from 'node:http';
import { digest } from './rpc-source-binding.mjs';

const check = (value, reason) => { if (!value) throw Error(reason); };
const same = (a,b) => JSON.stringify(a) === JSON.stringify(b);
const methods = new Set(['eth_chainId', 'eth_getBlockByHash', 'eth_getBlockByNumber', 'eth_getProof', 'eth_getCode']);

// Prospective transport for a separately approved on-host RPC endpoint. It is
// not installed in 056-E or activated by this release. The caller must remain
// inside its approved journal's synchronous dispatch fence. In synthetic mode,
// only a supplied fake HTTP request factory is admitted.
export function createLoopbackReadHandoff({ permissionBytes, trustedPermissionSha256, clock, requestFactory }) {
  check(typeof clock === 'function' && typeof trustedPermissionSha256 === 'string' &&
    /^[a-f0-9]{64}$/.test(trustedPermissionSha256) && digest(permissionBytes) === trustedPermissionSha256,
    'TRANSPORT_PERMISSION_PIN_REQUIRED');
  const permission = JSON.parse(Buffer.from(permissionBytes));
  const { mode, endpoint, sequence, maxResponseBytes, timeoutMs, expires } = permission;
  check(['SYNTHETIC_HTTP_FIXTURE','OWN_NODE_APPROVED_READ_ONLY'].includes(mode) && permission.approved === true &&
    permission.chainId === 97 && Number.isSafeInteger(expires) && expires > clock() &&
    Array.isArray(sequence) && sequence.length > 0 && sequence.length <= 32 &&
    sequence.every(row => typeof row.id === 'string' && /^[\w-]{1,128}$/.test(row.id) && methods.has(row.method) && Array.isArray(row.params)) &&
    new Set(sequence.map(row => row.id)).size === sequence.length &&
    Number.isSafeInteger(maxResponseBytes) && maxResponseBytes > 0 && maxResponseBytes <= 2*1024*1024 &&
    Number.isSafeInteger(timeoutMs) && timeoutMs > 0 && timeoutMs <= 30000, 'TRANSPORT_SCOPE_INVALID');
  const url = new URL(endpoint);
  check(url.protocol === 'http:' && url.hostname === '127.0.0.1' && url.port && url.pathname === '/' &&
    !url.username && !url.password && !url.search && !url.hash && url.href === endpoint, 'ONLY_EXACT_LOOPBACK_ENDPOINT');
  check(mode !== 'SYNTHETIC_HTTP_FIXTURE' || (typeof requestFactory === 'function' && requestFactory !== nodeRequest),
    'SYNTHETIC_HTTP_FACTORY_REQUIRED');
  // Preserve the existing external adapter HOLD. Actual on-host HTTP
  // activation requires a separately approved operator integration with the
  // original independent checkpoint and journal authority. The current
  // candidate admits only the injected, non-network fixture factory.
  check(mode === 'SYNTHETIC_HTTP_FIXTURE', 'OWN_NODE_LIVE_ADAPTER_NOT_ADMITTED');
  const send = requestFactory;
  let next = 0;
  let inFlight = false;
  let stopped = false;
  return function handoff(rawRequest) {
    check(!stopped && !inFlight && clock() < expires && Buffer.isBuffer(rawRequest) && rawRequest.length <= 65536,
      'TRANSPORT_STOPPED_OR_EXPIRED');
    const parsed = JSON.parse(rawRequest.toString('utf8'));
    const expected = sequence[next];
    check(expected && same(parsed, { jsonrpc: '2.0', id: expected.id, method: expected.method, params: expected.params }),
      'TRANSPORT_REQUEST_OUTSIDE_APPROVAL');
    next++;
    inFlight = true;
    return new Promise((resolve, reject) => {
      let req;
      let finished = false;
      const finish = (error, bytes) => {
        if (finished) return;
        finished = true;
        inFlight = false;
        if (error) { stopped = true; reject(error); }
        else resolve(bytes);
      };
      try {
        req = send({ protocol: 'http:', hostname: '127.0.0.1', port: Number(url.port), path: '/', method: 'POST',
          agent: false, headers: { 'Content-Type': 'application/json', 'Content-Length': rawRequest.length, Connection: 'close' } }, res => {
          if (res.statusCode !== 200 || (res.headers['content-encoding'] ?? 'identity') !== 'identity') {
            res.destroy(); finish(Error('RPC_HTTP_STATUS_OR_ENCODING')); return;
          }
          const chunks = [];
          let size = 0;
          res.on('data', chunk => {
            const bytes = Buffer.from(chunk);
            size += bytes.length;
            if (size > maxResponseBytes) { finish(Error('RPC_RESPONSE_LIMIT')); res.destroy(); req?.destroy(); }
            else chunks.push(bytes);
          });
          res.on('end', () => finish(undefined, Buffer.concat(chunks)));
          res.on('aborted', () => finish(Error('RPC_RESPONSE_ABORTED')));
          res.on('error', () => finish(Error('RPC_RESPONSE_ERROR')));
          res.on('close', () => { if (!res.complete) finish(Error('RPC_RESPONSE_INCOMPLETE')); });
        });
        req.on('error', () => finish(Error('RPC_REQUEST_ERROR')));
        req.setTimeout(timeoutMs, () => { finish(Error('RPC_TIMEOUT')); req.destroy(); });
        // node:http does not follow redirects. The endpoint is numeric
        // loopback, no external DNS or proxy is used, and no retry is attempted.
        req.end(rawRequest);
      } catch (error) { finish(error); req?.destroy(); }
    });
  };
}
