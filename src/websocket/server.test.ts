import type http from "node:http";
import { describe, expect, it } from "vitest";

import { extractWsToken } from "./server.js";

/**
 * The token used to travel in the query string, which put a valid session
 * credential into every access log, `Referer` and proxy trace. It now rides in
 * the subprotocol list — the only header a browser can set on a WebSocket
 * handshake — with the query string kept as a fallback for pages loaded from the
 * previous bundle.
 *
 * These tests pin the precedence, because getting it wrong is silent: the socket
 * connects either way, and only the logs show which path was taken.
 */

function fakeReq(headers: Record<string, string> = {}): http.IncomingMessage {
  return { headers } as http.IncomingMessage;
}

function wsUrl(query = ""): URL {
  return new URL(`/ws${query}`, "http://localhost");
}

describe("extractWsToken", () => {
  it("reads the token from the subprotocol list", () => {
    const result = extractWsToken(
      fakeReq({ "sec-websocket-protocol": "lc.v1, lc.token.abc.def.ghi" }),
      wsUrl(),
    );
    expect(result).toEqual({ token: "abc.def.ghi", viaQuery: false });
  });

  it("tolerates arbitrary spacing in the header", () => {
    const result = extractWsToken(
      fakeReq({ "sec-websocket-protocol": "  lc.v1 ,   lc.token.xyz  " }),
      wsUrl(),
    );
    expect(result).toEqual({ token: "xyz", viaQuery: false });
  });

  it("prefers the header over the query string", () => {
    const result = extractWsToken(
      fakeReq({ "sec-websocket-protocol": "lc.token.fromHeader" }),
      wsUrl("?token=fromQuery"),
    );
    expect(result).toEqual({ token: "fromHeader", viaQuery: false });
  });

  it("falls back to the query string and flags it", () => {
    const result = extractWsToken(fakeReq(), wsUrl("?token=legacy"));
    expect(result).toEqual({ token: "legacy", viaQuery: true });
  });

  it("returns null when neither carries a token", () => {
    expect(extractWsToken(fakeReq({ "sec-websocket-protocol": "lc.v1" }), wsUrl())).toEqual({
      token: null,
      viaQuery: false,
    });
    expect(extractWsToken(fakeReq(), wsUrl())).toEqual({ token: null, viaQuery: false });
  });

  it("ignores an empty lc.token. marker instead of authenticating with it", () => {
    const result = extractWsToken(fakeReq({ "sec-websocket-protocol": "lc.v1, lc.token." }), wsUrl());
    expect(result.token).toBeNull();
  });

  it("does not mistake a lookalike prefix for the token", () => {
    const result = extractWsToken(
      fakeReq({ "sec-websocket-protocol": "lc.v1, xlc.token.nope" }),
      wsUrl(),
    );
    expect(result.token).toBeNull();
  });
});
