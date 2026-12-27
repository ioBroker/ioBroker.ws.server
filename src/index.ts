import { parse, type ParsedUrlQuery } from 'node:querystring';
import type { IncomingMessage, Server as HTTPServer } from 'node:http';
import type { Server as HTTPSServer } from 'node:https';
import { randomUUID } from 'node:crypto';
import { WebSocketServer, type WebSocket, type MessageEvent } from 'ws';

/** Maximum message size that the server accepts */
const MAX_PAYLOAD = 524_288_000;

const MESSAGE_TYPES: Record<string, number> = {
    MESSAGE: 0,
    PING: 1,
    PONG: 2,
    CALLBACK: 3,
};

const DEBUG = false;

/**
 * How long the server reports a request to the client as still running. A handler that never calls its callback
 * would otherwise be reported for the life of the connection; after this time its id is forgotten and the client
 * gives up on it as it did before.
 */
const MAX_RUNNING_REPORT = 3_600_000;

export type SocketEventHandler = (...args: any[]) => void;

export type { WebSocket };

export interface SocketACL {
    user: `system.user.${string}` | '';
    groups: `system.group.${string}`[];
    object?: {
        read: boolean;
        list: boolean;
        write: boolean;
        delete: boolean;
    };
    state?: {
        list: boolean;
        read: boolean;
        write: boolean;
        delete: boolean;
        create: boolean;
    };
    users?: {
        create: boolean;
        delete: boolean;
        write: boolean;
    };
    other?: {
        http: boolean;
        execute: boolean;
        sendto: boolean;
    };
    file?: {
        list: boolean;
        create: boolean;
        write: boolean;
        read: boolean;
        delete: boolean;
    };
}

export class Socket {
    public ws: WebSocket;
    public id: string; // unique transport id of the socket, generated on the server

    // this variable is used by @iobroker/socket-classes to store the auth flag
    public _secure: boolean = false;
    // this variable is used by @iobroker/socket-classes to store the sessionID by authentication
    public _sessionID: string | undefined;
    // this variable is used by @iobroker/socket-classes to store ACL
    public _acl: SocketACL | null = null;
    // this variable is used by @iobroker/socket-classes to store subscribe settings
    public subscribe:
        | {
              fileChange?: { regex: RegExp; pattern: string }[];
              stateChange?: { regex: RegExp; pattern: string }[];
              objectChange?: { regex: RegExp; pattern: string }[];
              log?: { regex: RegExp; pattern: string }[];
          }
        | undefined = undefined;
    // this variable is used by @iobroker/socket-classes to store authentication pending
    public _authPending: ((isUserAuthenticated: boolean, isAuthenticationUsed: boolean) => void) | undefined;
    // this variable is used by @iobroker/socket-classes
    public _name: string;
    // this variable is used by @iobroker/socket-classes
    public _lastActivity: number | undefined;
    // this variable is used by @iobroker/socket-classes
    public _sessionTimer: NodeJS.Timeout | undefined;
    // this variable is used by @iobroker/socket-classes
    public _sessionExpiresAt: number | undefined;

    // used by cloud
    public _apiKeyOk: boolean | undefined;
    // used by cloud
    public _subSockets: Record<string, Socket> | undefined;
    // used by cloud
    public __apiVersion: string | undefined;
    public ___socket: Socket | undefined; // store the main socket under ___socket

    public conn: {
        request: {
            sessionID: string;
            pathname: string;
            query?: ParsedUrlQuery;
            headers?: { cookie?: string; authorization?: string };
        };
        authorization?: string;
    };
    public connection: { remoteAddress: string };
    /** Query object from URL */
    public query: ParsedUrlQuery;

    // The event names come from the client, so this object must not inherit
    // anything from Object.prototype. Otherwise, a message named e.g. "toString"
    // would find a "handler" that is not an array.
    readonly #handlers: Record<string, SocketEventHandler[] | undefined> = Object.create(null) as Record<
        string,
        SocketEventHandler[] | undefined
    >;
    #messageId: number = 0;
    #pingInterval: NodeJS.Timeout | null;
    #lastPong: number = Date.now();
    #customHandler: boolean = false;
    /** The requests with a callback that a handler has received and not answered yet: id -> since when */
    readonly #running = new Map<number, number>();

    /**
     *
     * @param ws WebSocket object from ws package
     * @param options Options
     * @param options.id unique transport id of the socket. If not provided, a random one is generated
     * @param options.sessionID authentication session id, only set for a real (cookie) session
     * @param options.query query object from URL
     * @param options.remoteAddress IP address of the client
     * @param options.pathname path of the request URL for different handlers on one server
     * @param options.cookie cookie string
     * @param options.authorization headers.authorization string
     */
    constructor(
        ws: WebSocket,
        options: {
            id?: string;
            sessionID: string;
            query: ParsedUrlQuery;
            remoteAddress: string;
            pathname: string;
            cookie?: string;
            authorization?: string;
        },
    ) {
        this.ws = ws;
        this._name = options.query.name as string;
        this.query = options.query;
        this.connection = { remoteAddress: options.remoteAddress };
        this.id = options.id || randomUUID();

        // simulate interface of socket.io
        this.conn = {
            request: {
                sessionID: options.sessionID,
                pathname: options.pathname,
                query: options.query,
                headers: { cookie: options.cookie, authorization: options.authorization },
            },
            authorization: options.authorization,
        };

        this.#pingInterval = setInterval(() => {
            if (Date.now() - this.#lastPong > 5000) {
                try {
                    ws.send(JSON.stringify([MESSAGE_TYPES.PING]));
                } catch {
                    this.close();
                    return;
                }
            }
            if (Date.now() - this.#lastPong > 15000) {
                this.close();
                return;
            }
            this.#reportRunning();
        }, 5000);

        ws.onmessage = (event: MessageEvent): void => {
            if (this.#customHandler) {
                // do not process any messages
                return;
            }
            this.#lastPong = Date.now();

            if (!event?.data || typeof event.data !== 'string') {
                console.error(`Received invalid event: ${JSON.stringify(event?.data)}`);
                return;
            }
            let messageArray: any[];
            try {
                messageArray = JSON.parse(event.data);
            } catch {
                console.error(`Received invalid event: ${JSON.stringify(event)}`);
                return;
            }

            const type: number = messageArray[0];
            const id: number = messageArray[1];
            const name: string = messageArray[2];
            // A client can send anything, so only a real array is accepted as an
            // argument list. Everything else is treated like "no arguments".
            const args: any[] = Array.isArray(messageArray[3]) ? messageArray[3] : [];

            if (type === MESSAGE_TYPES.CALLBACK) {
                if (DEBUG) {
                    console.log(name);
                }
                // Only a request that a handler takes can be answered, so only such one is reported as running
                if (this.#handlers[name] || this.#handlers['*']) {
                    this.#running.set(id, Date.now());
                }
                if (this.#handlers[name]) {
                    this.#withCallback(name, false, id, ...args);
                }
                if (this.#handlers['*']) {
                    this.#withCallback(name, true, id, ...args);
                }
            } else if (type === MESSAGE_TYPES.MESSAGE) {
                if (DEBUG) {
                    console.log(name);
                }
                if (this.#handlers[name]) {
                    if (args) {
                        setImmediate(() => this.#handlers[name]?.forEach(cb => cb.apply(this, args)));
                    } else {
                        setImmediate(() => this.#handlers[name]?.forEach(cb => cb.call(this)));
                    }
                }
                // If the handler for all messages exists, call it
                if (this.#handlers['*']) {
                    if (args) {
                        const wildcardArgs = args.slice();
                        wildcardArgs.unshift(name);
                        setImmediate(() => this.#handlers['*']?.forEach(cb => cb.apply(this, wildcardArgs)));
                    } else {
                        setImmediate(() => this.#handlers['*']?.forEach(cb => cb.call(this, name)));
                    }
                }
            } else if (type === MESSAGE_TYPES.PING) {
                ws.send(JSON.stringify([MESSAGE_TYPES.PONG]));
            } else if (type === MESSAGE_TYPES.PONG) {
                // lastPong saved
            } else {
                console.log(`Received unknown event type: ${type}`);
            }
        };
    }

    /**
     * Do not start ping/pong, do not process any messages and do not send any, as it will be processed by custom handler
     */
    enableCustomHandler(onCloseForced?: () => void): void {
        if (!this.#customHandler) {
            if (this.#pingInterval) {
                clearInterval(this.#pingInterval);
                this.#pingInterval = null;
            }
            this.#customHandler = true;

            const names: string[] = Object.keys(this.#handlers);
            for (const name of names) {
                delete this.#handlers[name];
            }
            if (onCloseForced) {
                // Inform custom handler, that ws socket was closed
                this.#handlers.disconnect = [onCloseForced];
            }
        }
    }

    /**
     * Install handler on event
     */
    on(name: string, cb: SocketEventHandler): void {
        if (this.#customHandler) {
            throw new Error('Cannot use on() with custom handler');
        }
        if (cb) {
            this.#handlers[name] ||= [];
            this.#handlers[name].push(cb);
        }
    }

    /**
     * Remove handler from event
     */
    off(name?: string, cb?: SocketEventHandler): void {
        if (this.#customHandler) {
            throw new Error('Cannot use off() with custom handler');
        }

        if (name && this.#handlers[name] && cb) {
            const pos = this.#handlers[name].indexOf(cb);
            if (pos !== -1) {
                this.#handlers[name].splice(pos, 1);
                if (!this.#handlers[name].length) {
                    delete this.#handlers[name];
                }
            }
        } else if (name && this.#handlers[name]) {
            delete this.#handlers[name];
        } else if (!name) {
            Object.keys(this.#handlers).forEach(name => {
                delete this.#handlers[name];
            });
        }
    }

    emit(name: string, ...args: any[]): void {
        if (this.#customHandler) {
            throw new Error('Cannot use emit() with custom handler');
        }

        this.#messageId++;
        if (this.#messageId >= 0xffffffff) {
            this.#messageId = 1;
        }
        try {
            if (!args?.length) {
                this.ws.send(JSON.stringify([MESSAGE_TYPES.MESSAGE, this.#messageId, name]));
            } else {
                this.ws.send(JSON.stringify([MESSAGE_TYPES.MESSAGE, this.#messageId, name, args]));
            }
        } catch {
            // socket is closing or closed
        }
    }

    /**
     * Tells the client which of its requests are still being worked on.
     *
     * The client calls the callback of a request with `'timeout'` if no answer came within its `callbackTimeout`
     * (30 seconds by default). A request may take longer than that and still be fine - packing a large project into
     * a ZIP on the host, for instance - and socket.io, which this server replaced, never gave up on one. A client
     * that knows this message waits for the requests named in it as long as the connection lives; an older client
     * takes it for a pong and ignores the list. It goes out every 5 seconds while requests are open, whatever else
     * the client receives: a client that gets state changes all the time never sends a ping of its own.
     */
    #reportRunning(): void {
        if (!this.#running.size) {
            return;
        }
        const now = Date.now();
        const ids: number[] = [];
        for (const [id, since] of this.#running) {
            if (now - since > MAX_RUNNING_REPORT) {
                this.#running.delete(id);
            } else {
                ids.push(id);
            }
        }
        if (ids.length) {
            try {
                this.ws.send(JSON.stringify([MESSAGE_TYPES.PONG, 0, 'running', ids]));
            } catch {
                // socket is closing or closed
            }
        }
    }

    #responseWithCallback(name: string, id: number, ...args: any[]): void {
        this.#running.delete(id);
        // error cannot be converted normally, so try to use internal function for it
        if (args && args[0] instanceof Error) {
            args[0] = args[0].toString();
        }

        try {
            if (!args?.length) {
                this.ws.send(JSON.stringify([MESSAGE_TYPES.CALLBACK, id, name]));
            } else {
                this.ws.send(JSON.stringify([MESSAGE_TYPES.CALLBACK, id, name, args]));
            }
        } catch {
            // socket is closing or closed
        }
    }

    #withCallback(name: string, wildcards: boolean, id: number, ...args: any[]): void {
        if (!args?.length) {
            setImmediate(() => {
                if (wildcards) {
                    this.#handlers['*']?.forEach(cb =>
                        cb.call(this, name, (...responseArgs: any[]) =>
                            this.#responseWithCallback(name, id, ...responseArgs),
                        ),
                    );
                } else {
                    this.#handlers[name]?.forEach(cb =>
                        cb.call(this, (...responseArgs: any[]) =>
                            this.#responseWithCallback(name, id, ...responseArgs),
                        ),
                    );
                }
            });
        } else {
            setImmediate(() => {
                if (wildcards) {
                    const wildcardArgs = args.slice();
                    wildcardArgs.unshift(name);
                    wildcardArgs.push((...responseArgs: any[]) =>
                        this.#responseWithCallback(name, id, ...responseArgs),
                    );
                    this.#handlers['*']?.forEach(cb => cb.apply(this, wildcardArgs));
                } else {
                    this.#handlers[name]?.forEach(cb =>
                        cb.apply(this, [
                            ...args,
                            (...responseArgs: any[]) => this.#responseWithCallback(name, id, ...responseArgs),
                        ]),
                    );
                }
            });
        }
    }

    close(): void {
        if (this.#pingInterval) {
            clearInterval(this.#pingInterval);
            this.#pingInterval = null;
        }
        this.#running.clear();

        this.#handlers.disconnect?.forEach(cb => cb.apply(this));

        // delete all handlers
        Object.keys(this.#handlers).forEach(name => delete this.#handlers[name]);

        try {
            this.ws.close();
        } catch {
            // ignore
        }
    }

    // Indirectly used in cloud
    disconnect(): void {
        this.close();
    }
}

type IncomingMessageEx = IncomingMessage & { _wsNotAuth?: boolean };

export interface SocketIOOptions {
    /**
     * Refuse connections that a web page of another host opens. The browser tells in the `Origin` header where the page
     * comes from.
     *
     * - `true`: only pages from the host name the server is reached at, on any port
     * - list: additionally pages from these origins (`https://example.com`, `http://example.com:8080`) or host names
     *   (`example.com`, on any port). `*` allows all of them.
     * - `false` or not defined: no check
     *
     * Clients that are no browser send no `Origin` and are never refused.
     */
    checkOrigin?: boolean | string[];
}

/** The log names a refused origin only once, but does not remember more than so many of them */
const MAX_REFUSED_ORIGINS = 100;

/** Host name of a URL in the spelling of the browser (lower case, punycode, normalized IPv6), or null */
function getHostname(url: string): string | null {
    try {
        return new URL(url).hostname || null;
    } catch {
        return null;
    }
}

/**
 * Check if the web page that sent a request may use the server.
 *
 * `X-Forwarded-Host` is trusted here: a web page cannot set headers of a web socket handshake, only a proxy does.
 *
 * @param req request of the client
 * @param allowed further allowed origins (`https://example.com`) or host names (`example.com`), `*` for all
 */
export function isOriginAllowed(req: IncomingMessage, allowed?: string[]): boolean {
    const origin = req.headers.origin;
    if (!origin) {
        // not a browser
        return true;
    }

    // "null" - a sandboxed iframe, a local file - has no host name and can only be allowed by the list
    const hostname = getHostname(origin);
    if (hostname) {
        const hosts = [req.headers.host, req.headers[':authority'], req.headers['x-forwarded-host']]
            .flat()
            .flatMap(host => host?.split(',') || [])
            .map(host => host.trim())
            .filter(host => host);
        if (hosts.some(host => getHostname(`http://${host}`) === hostname)) {
            return true;
        }
    }

    return !!allowed?.some(item => {
        const entry = item.trim().toLowerCase();
        if (entry.includes('://')) {
            // a slash at the end, as in a copied address, does not belong to an origin
            return entry.replace(/\/+$/, '') === origin.toLowerCase().replace(/\/+$/, '');
        }
        return (
            entry === '*' || entry === origin || (!!hostname && !!entry && getHostname(`http://${entry}`) === hostname)
        );
    });
}

export class SocketIO {
    /** This attribute is used to detect ioBroker socket */
    public ioBroker = true;
    public engine: {
        clientsCount: number;
    };

    #handlers: { [event: string]: SocketEventHandler[] } = Object.create(null) as {
        [event: string]: SocketEventHandler[];
    };
    #socketsList: Socket[] = [];
    #run: ((req: IncomingMessage, cb: (err: boolean) => void) => void)[] = [];
    readonly #refusedOrigins = new Set<string>();

    public sockets: {
        connected: Socket[]; // for socket.io 2.0 compatibility
        sockets: Socket[]; // for socket.io 4.0 compatibility
        emit: (name: string, ...args: any[]) => void;
        engine: {
            clientsCount: number;
        };
    };

    /**
     * @param server web server to attach to
     * @param options options of the web socket server
     */
    constructor(server: HTTPServer | HTTPSServer, options?: SocketIOOptions) {
        const checkOrigin = options?.checkOrigin;

        const wss = new WebSocketServer({
            server,
            verifyClient: (info, done): void => {
                if (checkOrigin && !isOriginAllowed(info.req, Array.isArray(checkOrigin) ? checkOrigin : undefined)) {
                    this.#reportRefusedOrigin(info.req);
                    done(false, 403, 'Forbidden');
                    return;
                }

                if (this.#run.length) {
                    let responded = 0;
                    const total = this.#run.length;
                    let hasError = false;

                    this.#run.forEach(cb =>
                        cb(info.req, err => {
                            if (err) {
                                hasError = true;
                            }
                            responded++;
                            if (responded === total) {
                                if (hasError) {
                                    (info.req as IncomingMessageEx)._wsNotAuth = true;
                                }
                                done(true);
                            }
                        }),
                    );
                } else {
                    done(true);
                }
            },
            perMessageDeflate: {
                zlibDeflateOptions: {
                    chunkSize: 1024,
                    memLevel: 9,
                    // Level 9 bought 3.5 % fewer bytes than 6 for 2.7 times the CPU (measured on a project file of
                    // 2.2 MB: 228 KB in 32 ms against 236 KB in 12 ms) - on a Raspberry Pi that is the difference
                    // between a tenth and a third of a second, for every large answer
                    level: 6,
                },
                zlibInflateOptions: {
                    chunkSize: 16 * 1024,
                },
                clientNoContextTakeover: true,
                serverNoContextTakeover: true,
            },
            maxPayload: MAX_PAYLOAD,
        });

        wss.on('connection', (ws: WebSocket, request: IncomingMessageEx) => {
            if (DEBUG) {
                console.log('connected');
            }

            if (!request) {
                console.error('Unexpected behaviour: request is NULL!');
            }

            if (request?._wsNotAuth) {
                const ip: string | undefined =
                    (request.headers['x-forwarded-for'] as string) || request.socket.remoteAddress;

                this.#handlers.error?.forEach(cb => cb('error', `authentication failed for ${ip}`));
                ws.send(JSON.stringify([MESSAGE_TYPES.MESSAGE, 401, 'reauthenticate']));
                setTimeout(() => ws?.close(), 500);
            } else {
                let query;

                try {
                    if (request) {
                        const queryString = (request.url || '').split('?')[1];
                        query = parse(queryString || '');
                    }
                } catch {
                    query = null;
                }

                if (query && query.sid) {
                    const socket = new Socket(ws, {
                        // The socket id is a pure transport identifier and is generated on the
                        // server. The sid from the query is chosen by the client (@iobroker/ws
                        // simply uses Date.now()), so it is neither unique nor trustworthy and
                        // must not be used to route instance messages or to key subscriptions.
                        id: randomUUID(),
                        // The sid from the query must not be used as an authentication session
                        // id either: doing so makes every connection look session-authenticated,
                        // which shadows the user/pass login and keeps that path unreachable.
                        // Only a real session, set from the connect.sid cookie during the
                        // upgrade, belongs here.
                        // @ts-expect-error sessionID could exists
                        sessionID: request.sessionID || '',
                        query,
                        remoteAddress: request.socket.remoteAddress || '',
                        pathname: (request.url || '').split('?')[0],
                        cookie: request.headers.cookie,
                        authorization: request.headers.authorization || (request.headers.Authorization as string),
                    });
                    this.#socketsList.push(socket);
                    this.sockets.engine.clientsCount = this.#socketsList.length;

                    ws.onclose = () => {
                        if (DEBUG) {
                            console.log('closed');
                        }
                        let i;
                        for (i = 0; i < this.#socketsList.length; i++) {
                            if (this.#socketsList[i].ws === ws) {
                                this.#socketsList[i].close();
                                this.#socketsList.splice(i, 1);
                                this.sockets.engine.clientsCount = this.#socketsList.length;
                                return;
                            }
                        }
                    };

                    ws.onerror = error => {
                        if (this.#handlers.error) {
                            this.#handlers.error.forEach(cb => cb('error', error));
                        } else {
                            console.error(`Web socket error: ${JSON.stringify(error)}`);
                        }
                        ws?.close();
                    };

                    // install handlers
                    if (this.#handlers.connection?.length) {
                        // we have a race condition here.
                        // If the user is not admin, it will be requested for him the rights and no handlers will be installed.
                        // So we must be sure that all event handlers are installed before sending ___ready___.
                        let timeout: NodeJS.Timeout | null = setTimeout(() => {
                            timeout = null;
                            socket.emit('___ready___');
                            console.warn('Sent ready, but not all handlers installed!');
                        }, 1500); // TODO, This parameter must be configurable

                        this.#handlers.connection.forEach((cb: (s: Socket, response: () => void) => void): void =>
                            cb(socket, (customHandler?: boolean): void => {
                                if (timeout) {
                                    clearTimeout(timeout);
                                    timeout = null;
                                    // If not custom handler, send ready
                                    if (!customHandler) {
                                        // say to a client we are ready
                                        socket.emit('___ready___');
                                    }
                                }
                            }),
                        );
                    } else {
                        socket.emit('___ready___');
                    }
                } else {
                    if (request) {
                        const ip: string | undefined =
                            (request.headers['x-forwarded-for'] as string) || request.socket.remoteAddress;

                        this.#handlers.error?.forEach(cb => cb('error', `No sid found from ${ip}`));
                    } else {
                        this.#handlers.error?.forEach(cb => cb('error', 'No sid found'));
                    }

                    ws.send(JSON.stringify([MESSAGE_TYPES.MESSAGE, 501, 'error', ['invalid sid']]));

                    setTimeout(() => ws?.close(), 500);
                }
            }
        });

        wss.on('error', (error: Error): void => {
            if (this.#handlers.error) {
                this.#handlers.error.forEach(cb => cb('error', error));
            } else {
                console.error(`Web socket server error: ${error}`);
            }
        });

        this.sockets = {
            connected: this.#socketsList, // for socket.io 2.0 compatibility
            sockets: this.#socketsList, // for socket.io 4.0 compatibility
            emit: (name: string, ...args: any[]): void =>
                this.#socketsList.forEach(socket => socket.emit(name, ...args)),
            engine: {
                clientsCount: 0,
            },
        };

        this.engine = this.sockets.engine;
    }

    /** Tell once per origin that it was refused: the page tries it again and again */
    #reportRefusedOrigin(req: IncomingMessage): void {
        const origin = (req.headers.origin || '').substring(0, 200);
        if (this.#refusedOrigins.has(origin) || this.#refusedOrigins.size >= MAX_REFUSED_ORIGINS) {
            return;
        }
        this.#refusedOrigins.add(origin);
        const host = (req.headers.host || '').substring(0, 200);
        this.#handlers.error?.forEach(cb =>
            cb(
                'error',
                `connection from the web page ${JSON.stringify(origin)} to ${JSON.stringify(host)} refused: not an allowed origin`,
            ),
        );
    }

    on(name: string, cb: SocketEventHandler): void {
        if (cb) {
            this.#handlers = this.#handlers || {};
            this.#handlers[name] = this.#handlers[name] || [];
            this.#handlers[name].push(cb);
        }
    }

    off(name: string, cb: SocketEventHandler): void {
        if (this.#handlers && this.#handlers[name]) {
            const pos = this.#handlers[name].indexOf(cb);
            if (pos !== -1) {
                this.#handlers[name].splice(pos, 1);
                if (!this.#handlers[name].length) {
                    delete this.#handlers[name];
                }
            }
        }
    }

    use(cb: (req: IncomingMessage, cb: (err: boolean) => void) => void): SocketIO {
        this.#run.push(cb);
        return this;
    }

    close(): void {
        this.#socketsList.forEach(socket => socket.close());
    }
}
