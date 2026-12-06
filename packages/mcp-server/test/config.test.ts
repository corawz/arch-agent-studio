import { describe, expect, it } from "vitest";
import path from "node:path";
import { ConfigError, hostNameOf, isLoopbackHost, parseConfig } from "../src/index.js";

const SECRET = "s3cret-token-value-0123456789";

describe("parseConfig", () => {
  it("defaults to loopback, port 4747, preview on, no token, ./arch-exports", () => {
    const c = parseConfig([], {}, "/work");
    expect(c).toEqual({ previewEnabled: true, host: "127.0.0.1", port: 4747, allowedHosts: [], exportDir: path.resolve("/work", "arch-exports"), help: false });
    expect(c.host).not.toBe("0.0.0.0");
  });
  it("reads extra allowed host names and refuses anything that is not a bare name", () => {
    expect(parseConfig(["--allowed-hosts", "Arch.Example.com, preview.lan"], {}).allowedHosts).toEqual(["arch.example.com", "preview.lan"]);
    expect(parseConfig([], { ARCH_PREVIEW_ALLOWED_HOSTS: "a.example" }).allowedHosts).toEqual(["a.example"]);
    for (const bad of ["https://a.example", "a.example:443", "a.example/x", "user@a.example"]) {
      expect(() => parseConfig(["--allowed-hosts", bad], {}), bad).toThrow(ConfigError);
    }
    expect(hostNameOf("Arch.Example.com:8443")).toBe("arch.example.com");
    expect(hostNameOf("[::1]:4747")).toBe("[::1]");
  });
  it("reads flags and environment; flags win", () => {
    const c = parseConfig(["--host", "100.64.0.7", "--port=5050", "--export-dir", "out"], { ARCH_PREVIEW_HOST: "10.0.0.1", ARCH_PREVIEW_PORT: "6000" }, "/work");
    expect(c).toMatchObject({ host: "100.64.0.7", port: 5050, exportDir: path.resolve("/work", "out") });
    expect(parseConfig([], { ARCH_PREVIEW_PORT: "0", ARCH_PREVIEW: "off" }).previewEnabled).toBe(false);
    expect(parseConfig(["--no-preview"], {}).previewEnabled).toBe(false);
  });
  it("takes the token only from the environment", () => {
    expect(parseConfig(["--preview-token"], { ARCH_PREVIEW_TOKEN: SECRET }).token).toBe(SECRET);
    expect(parseConfig([], { ARCH_PREVIEW_TOKEN: SECRET }).token).toBe(SECRET);
    expect(() => parseConfig(["--preview-token"], {})).toThrow(ConfigError);
    expect(() => parseConfig([], { ARCH_PREVIEW_TOKEN: "short" })).toThrow(/at least 16/);
  });
  it("refuses a token on the command line and never echoes it", () => {
    for (const argv of [[`--preview-token=${SECRET}`], ["--preview-token", SECRET]]) {
      try { parseConfig(argv, { ARCH_PREVIEW_TOKEN: SECRET }); expect.unreachable(); }
      catch (e) { expect(e).toBeInstanceOf(ConfigError); expect((e as Error).message).not.toContain(SECRET); }
    }
    try { parseConfig([], { ARCH_PREVIEW_TOKEN: "tooshort" }); expect.unreachable(); }
    catch (e) { expect((e as Error).message).not.toContain("tooshort"); }
  });
  it("rejects bad ports, hosts and unknown options", () => {
    expect(() => parseConfig(["--port", "70000"], {})).toThrow(ConfigError);
    expect(() => parseConfig(["--port", "abc"], {})).toThrow(ConfigError);
    expect(() => parseConfig(["--port"], {})).toThrow(ConfigError);
    expect(() => parseConfig(["--host", "a b"], {})).toThrow(ConfigError);
    expect(() => parseConfig(["--frobnicate"], {})).toThrow(ConfigError);
  });
  it("knows loopback names", () => {
    for (const h of ["127.0.0.1", "127.1.2.3", "localhost", "::1", "[::1]"]) expect(isLoopbackHost(h)).toBe(true);
    for (const h of ["0.0.0.0", "100.64.0.7", "example.com", "::"]) expect(isLoopbackHost(h)).toBe(false);
  });
});
