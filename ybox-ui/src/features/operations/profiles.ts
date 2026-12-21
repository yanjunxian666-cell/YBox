import type { SshEndpoint } from "./operations-api";

export const protocols = { ssh: "SSH", tunnel: "SSH 隧道", rdp: "RDP", telnet: "Telnet", serial: "串口" };
export type Protocol = keyof typeof protocols;
export type Forward = {
  name: string;
  kind: "local" | "remote" | "dynamic";
  bind: string;
  port: number;
  target: string;
  targetPort: number;
};
export type Variable = { name: string; value: string };
export type Secrets = { password: string | null; proxyPassword: string | null };
export function defaults(protocol: Protocol = "ssh") {
  return {
    protocol,
    note: "",
    color: "",
    auth: "password",
    identity: "",
    credential: "",
    hasPassword: false,
    hasProxyPassword: false,
    forwards: [] as Forward[],
    variables: [] as Variable[],
    proxy: "off",
    proxyHost: "127.0.0.1",
    proxyPort: 7890,
    proxyUser: "",
    proxyTimeout: 5,
    sftp: true,
    lrzsz: false,
    trzsz: false,
    sudo: false,
    x11: false,
    enhanced: false,
    pure: false,
    log: false,
    display: "localhost:0.0",
    sftpCommand: "",
    heartbeat: 0,
    timeout: 15,
    encoding: "UTF-8",
    term: "xterm-256color",
    directory: "",
    expires: "",
    baud: 115200,
    bits: 8,
    parity: "n",
    stop: 1,
  };
}
export type Profile = SshEndpoint & ReturnType<typeof defaults>;
export function createProfile(protocol: Protocol): Profile {
  return {
    id: "",
    name: "",
    host: protocol === "serial" ? "COM1" : "",
    username: "root",
    port: { ssh: 22, tunnel: 22, rdp: 3389, telnet: 23, serial: 1 }[protocol],
    ...defaults(protocol),
  };
}
export function normalizeProfile(server: SshEndpoint): Profile {
  return { ...defaults(), auth: "auto", ...server };
}
export function supportsFiles(server: SshEndpoint) {
  return (!server.protocol || server.protocol === "ssh") && server.sftp !== false && !server.pure;
}
export const profileKey = "ybox.ops.servers";
export const serversChangedEvent = "ybox:servers-changed";
export const monitorsChangedEvent = "ybox:monitors-changed";

export function notifyServersChanged() {
  window.dispatchEvent(new Event(serversChangedEvent));
}

export function notifyMonitorsChanged() {
  window.dispatchEvent(new Event(monitorsChangedEvent));
}
