import net from "node:net";
import { syncBuiltinESMExports } from "node:module";

const listen = net.Server.prototype.listen;
const connect = net.Socket.prototype.connect;
const unix = (first) => {
  const value = Array.isArray(first) ? first[0] : first;
  return typeof value === "string"
    ? value.startsWith("/")
    : Boolean(value && typeof value.path === "string" && value.path.startsWith("/"));
};

net.Server.prototype.listen = function (...args) {
  if (!unix(args[0])) throw Error("The standard fixture forbids TCP listeners");
  return listen.apply(this, args);
};
net.Socket.prototype.connect = function (...args) {
  if (!unix(args[0])) throw Error("The standard fixture forbids TCP connections");
  return connect.apply(this, args);
};
syncBuiltinESMExports();
globalThis.fetch = async () => {
  throw Error("The standard fixture forbids unmocked provider/network requests");
};
