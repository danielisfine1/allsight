// Which addresses "Verify installation" and the FTP archive pull may reach
// (outbound.ts). No network.

import assert from "node:assert/strict";
import { test } from "node:test";
import { isPublicAddress } from "./outbound.ts";

test("public IPv4 addresses are allowed (they used to be refused: the IPv4-mapped rule matched every one)", () => {
  for (const ip of ["66.147.236.106", "9.9.9.9", "8.8.8.8", "1.1.1.1", "172.32.0.1"]) assert.equal(isPublicAddress(ip), true, ip);
});

test("private, loopback, link-local, CGNAT, multicast and reserved IPv4 are refused", () => {
  for (const ip of ["10.0.0.5", "127.0.0.1", "169.254.169.254", "172.16.3.4", "192.168.1.1", "100.64.0.1", "0.0.0.0", "224.0.0.1", "240.0.0.1", "198.18.0.1"]) {
    assert.equal(isPublicAddress(ip), false, ip);
  }
});

test("IPv6: public allowed; loopback, unique-local, link-local, multicast refused", () => {
  assert.equal(isPublicAddress("2606:4700:4700::1111"), true);
  for (const ip of ["::1", "::", "fd00::1", "fe80::1", "ff02::1", "64:ff9b::a00:5"]) assert.equal(isPublicAddress(ip), false, ip);
});

test("IPv4-mapped IPv6 is judged as the IPv4 address inside it", () => {
  assert.equal(isPublicAddress("::ffff:8.8.8.8"), true);
  assert.equal(isPublicAddress("::ffff:10.0.0.5"), false);
  assert.equal(isPublicAddress("::ffff:127.0.0.1"), false);
  assert.equal(isPublicAddress("::ffff:a00:5"), false);
});

test("anything that isn't an address is refused", () => {
  assert.equal(isPublicAddress("example.com"), false);
  assert.equal(isPublicAddress(""), false);
});
