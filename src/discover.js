// PS4 LAN discovery: a small UDP broadcast scanner plus a cheap ARP-table lookup.
// The PS4 does not answer pings reliably; what works in practice is looking at
// who is on the network and asking FTP/HTTP ports who they are.

const dgram = require('dgram');
const os = require('os');
const net = require('net');
const fs = require('fs');

function localSubnets() {
  const out = [];
  const nets = os.networkInterfaces();
  for (const name of Object.keys(nets)) {
    for (const ni of nets[name] || []) {
      if (ni.family !== 'IPv4' || ni.internal) continue;
      const ip = ni.address.split('.').map(Number);
      const mask = (ni.netmask || '255.255.255.0').split('.').map(Number);
      const count = Math.min(512, 2 ** (32 - mask.reduce((a, b) => a + (b === 255 ? 8 : 0), 0)));
      out.push({ interface: name, address: ni.address, cidr: `${ni.address}/${maskToBits(ni.netmask)}`, ip, mask, count });
    }
  }
  return out;
}

function maskToBits(mask) {
  return (mask || '255.255.255.0')
    .split('.')
    .map((n) => parseInt(n, 10).toString(2).padStart(8, '0'))
    .join('')
    .replace(/0+$/, '').length;
}

function hostsIn(network, limit) {
  const { ip, mask } = network;
  const hosts = [];
  const base = ip.map((o, i) => o & mask[i]);
  const bits = ip.map((o, i) => ~mask[i] & 255);
  const total = bits.reduce((a, b) => a * (b + 1), 1);
  for (let n = 1; n < Math.min(total, limit + 1); n++) {
    const candidate = base.slice();
    let carry = n;
    for (let i = 3; i >= 0; i--) {
      const span = bits[i] + 1;
      candidate[i] = (base[i] + (carry % span)) & 255;
      carry = Math.floor(carry / span);
    }
    hosts.push(candidate.join('.'));
  }
  return hosts;
}

function tcpProbe(host, port, timeoutMs = 700) {
  return new Promise((resolve) => {
    const sock = new net.Socket();
    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      sock.destroy();
      resolve(ok);
    };
    sock.setTimeout(timeoutMs);
    sock.once('connect', () => finish(true));
    sock.once('timeout', () => finish(false));
    sock.once('error', () => finish(false));
    sock.connect(port, host);
  });
}

function readArp() {
  try {
    const raw = fs.readFileSync('/proc/net/arp', 'utf8');
    return raw
      .split('\n')
      .slice(1)
      .map((l) => l.trim().split(/\s+/))
      .filter((p) => p.length >= 4 && p[3])
      .map((p) => ({ ip: p[0], mac: p[3] }));
  } catch {
    return [];
  }
}

/**
 * Scan the local subnet(s) for a PS4.
 * opts: { subnet: '192.168.1', limit: 254, port: 2121 }
 */
async function scan(opts = {}) {
  const limit = Math.max(1, Math.min(1024, parseInt(opts.limit || 254, 10)));
  const port = parseInt(opts.port || 2121, 10);
  const subnets = opts.subnet
    ? [{ address: opts.subnet, cidr: opts.subnet, ip: opts.subnet.split('.').map(Number), mask: [255, 255, 255, 0] }]
    : localSubnets();
  if (!subnets.length) throw new Error('No non-internal IPv4 interface found. Pass ?subnet=192.168.1');

  const targets = [];
  for (const sn of subnets.slice(0, 4)) {
    for (const host of hostsIn(sn, limit)) targets.push(host);
  }
  const arp = readArp();
  const arpByIp = new Map(arp.map((a) => [a.ip, a.mac]));

  const results = [];
  const queue = targets.slice();
  const workers = Array.from({ length: 32 }, async () => {
    while (queue.length) {
      const host = queue.shift();
      const [ftpOpen, httpOpen] = await Promise.all([tcpProbe(host, port), tcpProbe(host, 80, 500)]);
      if (ftpOpen || httpOpen) {
        results.push({ ip: host, ftp: ftpOpen, http: httpOpen, mac: arpByIp.get(host) || null });
      }
    }
  });
  await Promise.all(workers);

  results.sort((a, b) => (b.ftp === a.ftp ? a.ip.localeCompare(b.ip) : b.ftp - a.ftp));
  return {
    scanned: targets.length,
    subnet: subnets.map((s) => s.cidr),
    candidates: results.map((r) => ({
      ...r,
      likely: r.ftp, // open on the GoldHEN FTP port: almost certainly a jailbroken PS4
    })),
  };
}

// Cheap hostname probe: the PS4 web browser / dev servers show up on 80,
// and GoldHEN's FTP on 2121. Used to name a host after the user typed its IP.
async function nameHost(ip) {
  const ftpOpen = await tcpProbe(ip, 2121, 900);
  const httpOpen = await tcpProbe(ip, 80, 900);
  const arp = readArp().find((a) => a.ip === ip) || null;
  return {
    ip,
    ftp: ftpOpen,
    http: httpOpen,
    mac: arp ? arp.mac : null,
    likely: ftpOpen ? 'ps4-goldhen' : httpOpen ? 'http-server' : 'unknown',
  };
}

module.exports = { scan, localSubnets, hostsIn, nameHost };

