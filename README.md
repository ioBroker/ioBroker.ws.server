# @iobroker/ws-server

This library is used for communication with the front-end via pure web-sockets.

It simulates `socket.io` interface.

It is used normally together with `@iobroker/ws` on the browser side, and it is not compatible with `socket.io.client` library.

## Usage

```js
const http = require('node:http');
const { SocketIO } = require('@iobroker/ws-server');

const requestListener = function (req, res) {
    res.writeHead(200);
    res.end('Hello, World!');
};

// create web server
const webServer = http.createServer(requestListener);
// create web socket server
const socketServer = new SocketIO(webServer);

// install event handlers on socket connection
function onConnection(socket, initDone) {
    console.log('==> Connected IP: ' + socket.connection.remoteAddress);

    socket.on('customMessage', function (data, cb) {
        console.log('Received ' + data);
        cb(data + 1);
    });

    socket.on('disconnect', function (error) {
        console.log(`<== Disconnect from ${socket.connection.remoteAddress}: ${error}`);
    });

    initDone && initDone();
}

// install event handlers of the socket server
socketServer.on('connection', onConnection);
socketServer.on('error', (e, details) => console.error(`Server error: ${e}${details ? ' - ' + details : ''}`));

// start web server
webServer.listen(5000);
```

### Web pages of other hosts

With the option `checkOrigin` the server only accepts web pages that come from the host name it is reached at:

```js
// only pages from the same host name, on any port
const socketServer = new SocketIO(webServer, { checkOrigin: true });

// additionally pages from these origins or host names
const socketServer = new SocketIO(webServer, { checkOrigin: ['https://iobroker.example.com', 'my-panel'] });
```

Clients that are no browser send no `Origin` and are never refused. A reverse proxy must pass on the original host name in `Host` or `X-Forwarded-Host`, or its public address must be in the list. The check does not replace the authentication.

<!--
	Placeholder for the next version (at the beginning of the line):
	### **WORK IN PROGRESS**
-->

## Changelog
### **WORK IN PROGRESS**

- (@GermanBluefox) Added: the option `checkOrigin` refuses connections from web pages of other hosts

### 4.6.0 (2026-12-05)

- (@GermanBluefox) Added: every 5 seconds the server tells the client which of its requests a handler has not answered yet, as `[PONG, 0, 'running', [ids]]`. A client from `@iobroker/ws` 3.2.0 on keeps waiting for them instead of giving up with `'timeout'` after 30 seconds - packing a large vis-2 project into a ZIP on the host took longer than that, and the export stopped without a file (ioBroker.vis-2#760). An older client takes the message for a pong. A request is reported for at most one hour

### 4.5.2 (2026-10-14)

- (@GermanBluefox) Changed: the messages are compressed with level 6 instead of 9. Level 9 saved 3.5 % of the bytes for 2.7 times the CPU (a project file of 2.2 MB: 228 KB in 32 ms against 236 KB in 12 ms on a desktop) - on a Raspberry Pi that is the difference between a tenth and a third of a second for every large answer

### 4.5.1 (2026-09-23)

- (@GermanBluefox) Fixed: a malformed frame could terminate the process. The argument list of a message is only used if it really is an array, so a `CALLBACK` frame without arguments or with a non-array argument list does not throw anymore.
- (@GermanBluefox) Fixed: event names that are inherited from `Object.prototype` (e.g. `toString`, `constructor`, `__proto__`) are handled like any other event name now. Before, such a message from a client terminated the process and `socket.on('constructor', cb)` threw an error.
- (@GermanBluefox) Added tests for the wire protocol, the connection lifecycle, the middlewares, the `Socket` and `SocketIO` API, the keep alive and the integration with `@iobroker/ws`

### 4.5.0 (2026-08-28)

- (@joltcoke) The `sid` from the query is not used as an authentication session id anymore. It is always present, so it shadowed the session check in `@iobroker/socket-classes` and made the authentication with `user`/`pass` in the query unreachable. `conn.request.sessionID` is only filled from a real session (the `connect.sid` cookie parsed during the upgrade) now.
- (@GermanBluefox) `socket.id` is a unique transport id generated on the server now. Before it was the session id (shared by all sockets of one browser session) or, without authentication, the client-supplied `sid`, which is only `Date.now()` and therefore neither unique nor trustworthy for routing instance messages.
- (@GermanBluefox) Updated packages
- (@GermanBluefox) A minimal supported Node.js version is 22.19.0 now

### 4.4.1 (2026-04-13)

- (@GermanBluefox) Corrected some possible errors

### 4.3.11 (2026-02-25)

- (@GermanBluefox) Updated packages

### 4.3.9 (2025-04-30)

- (@GermanBluefox) Correcting edge cases in the socket server

### 4.3.7 (2025-04-16)

- (@GermanBluefox) Added types for cloud application (as a client)

### 4.3.4 (2025-03-29)

- (@GermanBluefox) Added support for the wildcard message handlers

### 4.3.2 (2025-03-05)

- (@GermanBluefox) Updated TypeScript to 5.8

### 4.2.9 (2025-02-24)

- (@GermanBluefox) Added authentication by headers.

### 4.2.8 (2025-02-22)

- (@GermanBluefox) Added cookie support

### 4.2.6 (2025-02-11)

- (@GermanBluefox) Added type definitions used in `@iobroker/socket-classes`

### 4.2.2 (2025-02-05)

- (@GermanBluefox) Added the query path to the socket class
- (@GermanBluefox) Added support for different handlers for different paths

### 4.1.0 (2024-11-17)

- (@GermanBluefox) Corrected error with session ID

### 4.0.1 (2024-10-11)

- (@GermanBluefox) Corrected error with session ID and authentication
- (@GermanBluefox) Increased a major version to have a clear indicator for the new package

### 3.0.0 (2024-10-02)

- (@GermanBluefox) Package was rewritten with TypeScript
- BREAKING CHANGE: import of SocketIO class changed (see example above)

### 2.1.2 (2023-12-17)

- (foxriver76) increase maximum message size from 100 MB to 500 MB

### 2.1.1 (2023-07-31)

- (@GermanBluefox) Packages updated

### 2.1.0 (2022-05-19)

- (@GermanBluefox) Support interface of socket.io 4.0

### 2.0.0 (2022-04-24)

- (@GermanBluefox) renamed package into `@iobroker/ws-server`
- (@GermanBluefox) added error handlers

### 1.0.1 (2022-01-30)

- (@GermanBluefox) initial commit

## License

The MIT License (MIT)

Copyright (c) 2020-2026 Bluefox <dogafox@gmail.com>

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.
