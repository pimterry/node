// Flags: --experimental-quic --no-warnings

// Test: the address an endpoint binds when none is configured, and which
// endpoint connect() uses for a target of a given family.

import {
  hasQuic,
  hasIPv6,
  isLinux,
  isMacOS,
  isWindows,
  skip,
  mustCall,
} from '../common/index.mjs';
import assert from 'node:assert';

if (!hasQuic) {
  skip('QUIC is not enabled');
}

const { listen, connect } = await import('../common/quic.mjs');
const { QuicEndpoint } = await import('node:quic');

function serve(sessions, address) {
  return listen(mustCall(async (serverSession) => {
    await serverSession.closed;
  }, sessions), address && { endpoint: { address } });
}

// A default client connecting to an IPv4 server binds and reports 0.0.0.0.
{
  const server = await serve(1, '127.0.0.1:0');
  const client = await connect(server.address);
  const { endpoint } = client.connection;
  assert.strictEqual(endpoint.address.address, '0.0.0.0');
  assert.strictEqual(endpoint.address.family, 'ipv4');
  assert.notStrictEqual(endpoint.address.port, 0);
  const { local } = await client.opened;
  assert.strictEqual(local.address, '0.0.0.0');
  assert.strictEqual(local.port, endpoint.address.port);
  await client.close();
  await Promise.all([endpoint.close(), server.close()]);
}

// A new QuicEndpoint() passed to connect() binds 0.0.0.0 in the same way.
{
  const server = await serve(1, '127.0.0.1:0');
  const endpoint = new QuicEndpoint();
  assert.strictEqual(endpoint.address, undefined);
  const client = await connect(server.address, { endpoint });
  assert.strictEqual(endpoint.address.address, '0.0.0.0');
  await client.opened;
  await client.close();
  await Promise.all([endpoint.close(), server.close()]);
}

if (hasIPv6) {
  // A default client connecting to an IPv6 server binds and reports `::`.
  {
    const server = await serve(1, '[::1]:0');
    const client = await connect(server.address);
    const { endpoint } = client.connection;
    assert.strictEqual(endpoint.address.address, '::');
    assert.strictEqual(endpoint.address.family, 'ipv6');
    const { local } = await client.opened;
    assert.strictEqual(local.address, '::');
    assert.strictEqual(local.port, endpoint.address.port);
    await client.close();
    await Promise.all([endpoint.close(), server.close()]);
  }

  // A default server binds `::`, and connect() to that address reaches it.
  {
    const server = await serve(1);
    assert.strictEqual(server.address.address, '::');
    assert.strictEqual(server.address.family, 'ipv6');
    const client = await connect(server.address);
    const { endpoint } = client.connection;
    assert.notStrictEqual(endpoint, server);
    const { remote } = await client.opened;
    assert.strictEqual(remote.address, '::1');
    assert.strictEqual(remote.port, server.address.port);
    await client.close();
    await Promise.all([endpoint.close(), server.close()]);
  }

  // Two connections per family share one endpoint per family, not one overall.
  {
    const server4 = await serve(2, '127.0.0.1:0');
    const server6 = await serve(2, '[::1]:0');
    const first4 = await connect(server4.address);
    const first6 = await connect(server6.address);
    const second4 = await connect(server4.address);
    const second6 = await connect(server6.address);
    const endpoint4 = first4.connection.endpoint;
    const endpoint6 = first6.connection.endpoint;
    assert.notStrictEqual(endpoint6, endpoint4);
    assert.strictEqual(second4.connection.endpoint, endpoint4);
    assert.strictEqual(second6.connection.endpoint, endpoint6);
    const clients = [first4, first6, second4, second6];
    await Promise.all(clients.map((client) => client.opened));
    await Promise.all(clients.map((client) => client.close()));
    await Promise.all([endpoint4, endpoint6, server4, server6]
      .map((endpoint) => endpoint.close()));
  }

  // An unused endpoint configured for 127.0.0.1 is not picked for `::1`.
  {
    const server = await serve(1, '[::1]:0');
    const unbound4 = new QuicEndpoint({ address: '127.0.0.1:0' });
    const client = await connect(server.address);
    const { endpoint } = client.connection;
    assert.notStrictEqual(endpoint, unbound4);
    assert.strictEqual(endpoint.address.family, 'ipv6');
    await client.opened;
    await client.close();
    await Promise.all([endpoint.close(), unbound4.close(), server.close()]);
  }

  // Passing an endpoint of the other family to connect() rejects up front.
  {
    const server4 = await serve(1, '127.0.0.1:0');
    const server6 = await serve(0, '[::1]:0');
    const client = await connect(server4.address);
    const bound4 = client.connection.endpoint;
    const unbound4 = new QuicEndpoint({ address: '127.0.0.1:0' });
    const needsIPv6 = {
      code: 'ERR_INVALID_ARG_VALUE',
      message: /must use an IPv6 address to connect to ::1/,
    };
    for (const endpoint of [bound4, unbound4, { address: '0.0.0.0:0' }]) {
      await assert.rejects(connect(server6.address, { endpoint }), needsIPv6);
    }
    await assert.rejects(
      connect(server4.address, { endpoint: { address: '[::]:0' } }),
      { code: 'ERR_INVALID_ARG_VALUE', message: /must use an IPv4 address/ });
    await client.opened;
    await client.close();
    await Promise.all([bound4, unbound4, server4, server6]
      .map((endpoint) => endpoint.close()));
  }

  // A default server sees an IPv4 client as an IPv4-mapped IPv6 address.
  if (isLinux || isMacOS || isWindows) { // Other platforms may not support dual-stack
    const seen = Promise.withResolvers();
    const server = await listen(mustCall(async (serverSession) => {
      seen.resolve((await serverSession.opened).remote.address);
      await serverSession.closed;
    }));
    const client = await connect({
      address: '127.0.0.1',
      port: server.address.port,
    });
    const { endpoint } = client.connection;
    assert.strictEqual(endpoint.address.family, 'ipv4');
    await client.opened;
    assert.strictEqual(await seen.promise, '::ffff:127.0.0.1');
    await client.close();
    await Promise.all([endpoint.close(), server.close()]);
  }
}
