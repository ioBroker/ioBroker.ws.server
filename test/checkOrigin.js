'use strict';

const assert = require('node:assert');

const { TestClient, createTestServer } = require('./lib/helpers');
const { isOriginAllowed } = require('../build');

describe('Check of the origin', function () {
    this.timeout(15000);

    describe('isOriginAllowed', () => {
        const check = (headers, allowed) => isOriginAllowed({ headers }, allowed);

        it('allows clients without an origin, as they are no browser', () => {
            assert.strictEqual(check({ host: '192.168.1.10:8081' }), true);
        });

        it('allows pages of the same host name on any port and protocol', () => {
            assert.strictEqual(check({ host: '192.168.1.10:8081', origin: 'http://192.168.1.10:8081' }), true);
            assert.strictEqual(check({ host: '192.168.1.10:8081', origin: 'http://192.168.1.10:8082' }), true);
            assert.strictEqual(check({ host: 'iobroker.local', origin: 'https://iobroker.local' }), true);
            assert.strictEqual(check({ host: 'ioBroker.Local:8081', origin: 'http://iobroker.local:8081' }), true);
            assert.strictEqual(check({ host: '[fe80::1]:8081', origin: 'http://[fe80:0::1]:8081' }), true);
            assert.strictEqual(check({ ':authority': 'iobroker:8081', origin: 'https://iobroker:8081' }), true);
        });

        it('refuses pages of other hosts', () => {
            const host = '192.168.1.10:8081';
            for (const origin of [
                'http://evil.example',
                'https://evil.example:8081',
                'http://192.168.1.10.evil.example',
                'http://192.168.1.100:8081',
                'http://evil.example/192.168.1.10',
                'http://192.168.1.10@evil.example',
                'null',
                'file://',
                'nonsense',
            ]) {
                assert.strictEqual(check({ host, origin }), false, origin);
            }
            assert.strictEqual(check({ origin: 'http://evil.example' }), false, 'no host');
        });

        it('allows the public host name that a reverse proxy passes on', () => {
            const origin = 'https://home.example.com';
            assert.strictEqual(check({ host: '127.0.0.1:8081', origin }), false);
            assert.strictEqual(check({ host: '127.0.0.1:8081', origin, 'x-forwarded-host': 'home.example.com' }), true);
            assert.strictEqual(
                check({ host: '127.0.0.1:8081', origin, 'x-forwarded-host': 'home.example.com, inner:80' }),
                true,
            );
            assert.strictEqual(check({ host: '127.0.0.1:8081', origin, 'x-forwarded-host': 'other.example' }), false);
        });

        it('allows the origins and host names of the list', () => {
            const host = '127.0.0.1:8081';
            const origin = 'https://home.example.com';
            assert.strictEqual(check({ host, origin }, ['https://home.example.com']), true);
            assert.strictEqual(check({ host, origin }, ['other', ' https://Home.example.com/ ']), true);
            assert.strictEqual(check({ host, origin }, ['home.example.com']), true);
            assert.strictEqual(check({ host, origin }, ['*']), true);
            assert.strictEqual(check({ host, origin: 'null' }, ['null']), true);
            assert.strictEqual(check({ host, origin: 'file://' }, ['file://']), true);

            assert.strictEqual(check({ host, origin }, []), false);
            assert.strictEqual(check({ host, origin }, ['']), false);
            assert.strictEqual(check({ host, origin }, ['http://home.example.com']), false, 'other protocol');
            assert.strictEqual(check({ host, origin }, ['https://home.example.com:8443']), false, 'other port');
            assert.strictEqual(check({ host, origin }, ['example.com']), false, 'parent domain');
        });
    });

    describe('Option "checkOrigin"', () => {
        let server;
        const foreign = { origin: 'http://evil.example' };

        afterEach(async () => {
            await server?.destroy();
            server = null;
        });

        /** Connect like a page of the given origin, and answer whether the server accepted it */
        async function connect(wsOptions) {
            const client = new TestClient(`ws://127.0.0.1:${server.port}/?sid=1`, wsOptions);
            try {
                await client.opened;
            } catch (e) {
                return e.message;
            }
            await client.waitForReady();
            return true;
        }

        it('is off by default', async () => {
            server = await createTestServer();
            assert.strictEqual(await connect(foreign), true);
        });

        it('refuses the handshake of a page of another host', async () => {
            server = await createTestServer({ socketOptions: { checkOrigin: true } });
            assert.match(await connect(foreign), /403/);
            assert.strictEqual(server.sockets.length, 0);

            assert.strictEqual(await connect({ origin: `http://127.0.0.1:${server.port}` }), true);
            assert.strictEqual(await connect(), true, 'client without an origin');
            assert.strictEqual(server.sockets.length, 2);
        });

        it('does not ask the middlewares about a refused page', async () => {
            let asked = 0;
            server = await createTestServer({
                socketOptions: { checkOrigin: true },
                use: [
                    (_req, next) => {
                        asked++;
                        next(false);
                    },
                ],
            });
            assert.match(await connect(foreign), /403/);
            assert.strictEqual(asked, 0);
        });

        it('accepts the origins of the list', async () => {
            server = await createTestServer({ socketOptions: { checkOrigin: ['http://evil.example'] } });
            assert.strictEqual(await connect(foreign), true);
            assert.match(await connect({ origin: 'http://other.example' }), /403/);
        });

        it('checks with an empty list too', async () => {
            server = await createTestServer({ socketOptions: { checkOrigin: [] } });
            assert.match(await connect(foreign), /403/);
        });

        it('reports a refused origin only once', async () => {
            server = await createTestServer({ socketOptions: { checkOrigin: true } });
            await connect(foreign);
            await connect(foreign);
            await connect({ origin: 'http://other.example' });
            assert.strictEqual(server.errors.length, 2);
            assert.match(server.errors[0].error, /"http:\/\/evil\.example".*refused/);
            assert.match(server.errors[1].error, /"http:\/\/other\.example".*refused/);
        });
    });
});
