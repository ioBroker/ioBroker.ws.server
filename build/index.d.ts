import { type ParsedUrlQuery } from 'node:querystring';
import type { IncomingMessage, Server as HTTPServer } from 'node:http';
import type { Server as HTTPSServer } from 'node:https';
import { type WebSocket } from 'ws';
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
export declare class Socket {
    #private;
    ws: WebSocket;
    id: string;
    _secure: boolean;
    _sessionID: string | undefined;
    _acl: SocketACL | null;
    subscribe: {
        fileChange?: {
            regex: RegExp;
            pattern: string;
        }[];
        stateChange?: {
            regex: RegExp;
            pattern: string;
        }[];
        objectChange?: {
            regex: RegExp;
            pattern: string;
        }[];
        log?: {
            regex: RegExp;
            pattern: string;
        }[];
    } | undefined;
    _authPending: ((isUserAuthenticated: boolean, isAuthenticationUsed: boolean) => void) | undefined;
    _name: string;
    _lastActivity: number | undefined;
    _sessionTimer: NodeJS.Timeout | undefined;
    _sessionExpiresAt: number | undefined;
    _apiKeyOk: boolean | undefined;
    _subSockets: Record<string, Socket> | undefined;
    __apiVersion: string | undefined;
    ___socket: Socket | undefined;
    conn: {
        request: {
            sessionID: string;
            pathname: string;
            query?: ParsedUrlQuery;
            headers?: {
                cookie?: string;
                authorization?: string;
            };
        };
        authorization?: string;
    };
    connection: {
        remoteAddress: string;
    };
    /** Query object from URL */
    query: ParsedUrlQuery;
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
    constructor(ws: WebSocket, options: {
        id?: string;
        sessionID: string;
        query: ParsedUrlQuery;
        remoteAddress: string;
        pathname: string;
        cookie?: string;
        authorization?: string;
    });
    /**
     * Do not start ping/pong, do not process any messages and do not send any, as it will be processed by custom handler
     */
    enableCustomHandler(onCloseForced?: () => void): void;
    /**
     * Install handler on event
     */
    on(name: string, cb: SocketEventHandler): void;
    /**
     * Remove handler from event
     */
    off(name?: string, cb?: SocketEventHandler): void;
    emit(name: string, ...args: any[]): void;
    close(): void;
    disconnect(): void;
}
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
/**
 * Check if the web page that sent a request may use the server.
 *
 * `X-Forwarded-Host` is trusted here: a web page cannot set headers of a web socket handshake, only a proxy does.
 *
 * @param req request of the client
 * @param allowed further allowed origins (`https://example.com`) or host names (`example.com`), `*` for all
 */
export declare function isOriginAllowed(req: IncomingMessage, allowed?: string[]): boolean;
export declare class SocketIO {
    #private;
    /** This attribute is used to detect ioBroker socket */
    ioBroker: boolean;
    engine: {
        clientsCount: number;
    };
    sockets: {
        connected: Socket[];
        sockets: Socket[];
        emit: (name: string, ...args: any[]) => void;
        engine: {
            clientsCount: number;
        };
    };
    /**
     * @param server web server to attach to
     * @param options options of the web socket server
     */
    constructor(server: HTTPServer | HTTPSServer, options?: SocketIOOptions);
    on(name: string, cb: SocketEventHandler): void;
    off(name: string, cb: SocketEventHandler): void;
    use(cb: (req: IncomingMessage, cb: (err: boolean) => void) => void): SocketIO;
    close(): void;
}
