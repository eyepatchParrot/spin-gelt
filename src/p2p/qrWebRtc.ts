import { P2PMessage } from '../types/game';

/**
 * Zero-server WebRTC signaling & DataChannel manager using compressed Offer/Answer QR payloads.
 * Works both on local Wi-Fi (offline) and across networks via STUN ICE candidates.
 */

const ICE_SERVERS: RTCIceServer[] = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
  { urls: 'stun:stun.cloudflare.com:3478' },
];

export interface CompactSignalPayload {
  v: 1;
  t: 'O' | 'A'; // Offer or Answer
  n: string; // Sender display name
  id: string; // Sender peer ID
  s: string; // Compacted SDP
}

const BASE45_ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ $%*+-./:';

function encodeBase45(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 2) {
    if (i + 1 < bytes.length) {
      let n = (bytes[i] << 8) | bytes[i + 1];
      const c = n % 45;
      n = Math.floor(n / 45);
      const d = n % 45;
      const e = Math.floor(n / 45);
      out += BASE45_ALPHABET[c] + BASE45_ALPHABET[d] + BASE45_ALPHABET[e];
    } else {
      const c = bytes[i] % 45;
      const d = Math.floor(bytes[i] / 45);
      out += BASE45_ALPHABET[c] + BASE45_ALPHABET[d];
    }
  }
  return out;
}

function decodeBase45(str: string): Uint8Array {
  const bytes: number[] = [];
  for (let i = 0; i < str.length; i += 3) {
    const remaining = str.length - i;
    if (remaining >= 3) {
      const c = BASE45_ALPHABET.indexOf(str[i]);
      const d = BASE45_ALPHABET.indexOf(str[i + 1]);
      const e = BASE45_ALPHABET.indexOf(str[i + 2]);
      if (c < 0 || d < 0 || e < 0) throw new Error('Invalid Base45 QR code.');
      const n = c + d * 45 + e * 2025;
      if (n > 65535) throw new Error('Corrupted QR payload.');
      bytes.push((n >> 8) & 0xff, n & 0xff);
    } else if (remaining === 2) {
      const c = BASE45_ALPHABET.indexOf(str[i]);
      const d = BASE45_ALPHABET.indexOf(str[i + 1]);
      if (c < 0 || d < 0) throw new Error('Invalid Base45 QR code.');
      const n = c + d * 45;
      if (n > 255) throw new Error('Corrupted QR payload.');
      bytes.push(n);
    } else {
      throw new Error('Truncated Base45 QR code.');
    }
  }
  return new Uint8Array(bytes);
}

function uint8ToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlToUint8(str: string): Uint8Array {
  const padded = str.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((str.length + 3) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

async function deflateBytes(bytes: Uint8Array): Promise<Uint8Array | null> {
  if (typeof CompressionStream === 'undefined') return null;
  try {
    const cs = new CompressionStream('deflate-raw');
    const readPromise = new Response(cs.readable).arrayBuffer();
    const writer = cs.writable.getWriter();
    void writer.write(bytes as unknown as BufferSource).then(() => writer.close());
    const out = await Promise.race([
      readPromise,
      new Promise<never>((_, reject) =>
        window.setTimeout(() => reject(new Error('Compression timeout')), 350)
      ),
    ]);
    return new Uint8Array(out);
  } catch {
    return null;
  }
}

async function inflateBytes(bytes: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('This browser does not support compressed QR payloads.');
  }
  const ds = new DecompressionStream('deflate-raw');
  const readPromise = new Response(ds.readable).arrayBuffer();
  const writer = ds.writable.getWriter();
  void writer.write(bytes as unknown as BufferSource).then(() => writer.close());
  const out = await Promise.race([
    readPromise,
    new Promise<never>((_, reject) =>
      window.setTimeout(() => reject(new Error('QR payload decompression timed out.')), 1200)
    ),
  ]);
  return new Uint8Array(out);
}

interface ParsedCand {
  typ: 'host' | 'srflx' | 'relay';
  addr: string;
  port: number;
  ipv4: number[] | null;
}

function parseIpv4(addr: string): number[] | null {
  const parts = addr.split('.');
  if (parts.length !== 4) return null;
  const nums = parts.map((p) => Number(p));
  if (nums.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
  return nums;
}

/**
 * Packs a WebRTC DataChannel signal payload into ~95-145 binary bytes by storing
 * the SHA-256 fingerprint as 32 raw bytes, IPv4 candidates as 7 bytes each, and
 * reconstructing standard SDP boilerplate on decode.
 */
function packBinarySignal(payload: CompactSignalPayload): Uint8Array | null {
  const lines = payload.s.split(/\r?\n/);
  let ufrag = '';
  let pwd = '';
  let fpHex = '';
  let setup: 'actpass' | 'active' | 'passive' = payload.t === 'O' ? 'actpass' : 'active';
  let mid = '0';
  let sctpPort = 5000;
  const srflxCands: ParsedCand[] = [];
  const ipv4HostCands: ParsedCand[] = [];
  const otherCands: ParsedCand[] = [];

  for (const line of lines) {
    if (line.startsWith('a=ice-ufrag:')) {
      ufrag = line.slice('a=ice-ufrag:'.length).trim();
    } else if (line.startsWith('a=ice-pwd:')) {
      pwd = line.slice('a=ice-pwd:'.length).trim();
    } else if (line.startsWith('a=fingerprint:sha-256 ')) {
      fpHex = line.slice('a=fingerprint:sha-256 '.length).trim();
    } else if (line.startsWith('a=setup:')) {
      const val = line.slice('a=setup:'.length).trim();
      if (val === 'actpass' || val === 'active' || val === 'passive') setup = val;
    } else if (line.startsWith('a=mid:')) {
      mid = line.slice('a=mid:'.length).trim();
    } else if (line.startsWith('a=sctp-port:')) {
      sctpPort = Number(line.slice('a=sctp-port:'.length).trim()) || 5000;
    } else if (line.startsWith('a=candidate:')) {
      const tokens = line.slice('a=candidate:'.length).trim().split(/\s+/);
      // <foundation> <component> <proto> <priority> <addr> <port> typ <type> ...
      if (tokens.length >= 8 && tokens[1] === '1' && tokens[2].toLowerCase() === 'udp' && tokens[6] === 'typ') {
        const addr = tokens[4];
        const port = Number(tokens[5]);
        const typRaw = tokens[7];
        if (!Number.isInteger(port) || port <= 0 || port > 65535) continue;
        if (typRaw !== 'host' && typRaw !== 'srflx' && typRaw !== 'relay') continue;
        const ipv4 = parseIpv4(addr);
        const parsed: ParsedCand = { typ: typRaw, addr, port, ipv4 };
        if (typRaw === 'srflx' && ipv4) {
          if (!srflxCands.some((c) => c.addr === addr && c.port === port)) srflxCands.push(parsed);
        } else if (typRaw === 'host' && ipv4) {
          if (!ipv4HostCands.some((c) => c.addr === addr && c.port === port)) ipv4HostCands.push(parsed);
        } else {
          if (!otherCands.some((c) => c.addr === addr && c.port === port)) otherCands.push(parsed);
        }
      }
    }
  }

  const fpParts = fpHex.split(':');
  if (!ufrag || !pwd || fpParts.length !== 32) return null;
  const fpBytes = new Uint8Array(32);
  for (let i = 0; i < 32; i++) {
    const val = parseInt(fpParts[i], 16);
    if (Number.isNaN(val)) return null;
    fpBytes[i] = val;
  }

  // Keep up to 3 best candidates: 1 srflx + up to 2 LAN IPv4 hosts (or mDNS/other fallback)
  const chosen: ParsedCand[] = [];
  if (srflxCands.length > 0) chosen.push(srflxCands[0]);
  for (const c of ipv4HostCands) {
    if (chosen.length >= 3) break;
    chosen.push(c);
  }
  for (const c of otherCands) {
    if (chosen.length >= 3) break;
    // Skip IPv6 duplicates if we already have >=2 IPv4 paths
    if (chosen.length >= 2 && c.addr.includes(':')) continue;
    chosen.push(c);
  }

  const enc = new TextEncoder();
  const nameBytes = enc.encode(payload.n.slice(0, 16));
  const idBytes = enc.encode(payload.id.slice(0, 24));
  const ufragBytes = enc.encode(ufrag);
  const pwdBytes = enc.encode(pwd);
  const midBytes = enc.encode(mid);

  if (
    nameBytes.length > 255 ||
    idBytes.length > 255 ||
    ufragBytes.length > 255 ||
    pwdBytes.length > 255 ||
    midBytes.length > 255
  ) {
    return null;
  }

  const hasMid = mid !== '0';
  const hasPort = sctpPort !== 5000;
  const setupCode = setup === 'actpass' ? 0 : setup === 'active' ? 1 : 2;
  const flags =
    (payload.t === 'A' ? 1 : 0) |
    (setupCode << 1) |
    (hasMid ? 8 : 0) |
    (hasPort ? 16 : 0);

  const out: number[] = [flags];
  const pushLenBytes = (b: Uint8Array) => {
    out.push(b.length);
    for (let i = 0; i < b.length; i++) out.push(b[i]);
  };

  pushLenBytes(nameBytes);
  pushLenBytes(idBytes);
  pushLenBytes(ufragBytes);
  pushLenBytes(pwdBytes);
  for (let i = 0; i < 32; i++) out.push(fpBytes[i]);
  if (hasMid) pushLenBytes(midBytes);
  if (hasPort) out.push((sctpPort >> 8) & 0xff, sctpPort & 0xff);

  out.push(chosen.length);
  for (const c of chosen) {
    const typCode = c.typ === 'host' ? 0 : c.typ === 'srflx' ? 1 : 2;
    if (c.ipv4) {
      out.push(typCode); // 0, 1, or 2 => IPv4 compact
      out.push(c.ipv4[0], c.ipv4[1], c.ipv4[2], c.ipv4[3]);
      out.push((c.port >> 8) & 0xff, c.port & 0xff);
    } else {
      const addrBytes = enc.encode(c.addr);
      if (addrBytes.length > 255) continue;
      out.push(3, typCode); // 3 => string addr
      pushLenBytes(addrBytes);
      out.push((c.port >> 8) & 0xff, c.port & 0xff);
    }
  }

  return new Uint8Array(out);
}

function unpackBinarySignal(buf: Uint8Array): CompactSignalPayload {
  const dec = new TextDecoder();
  let off = 0;
  const readByte = () => {
    if (off >= buf.length) throw new Error('Truncated binary QR payload.');
    return buf[off++];
  };
  const readBytes = (len: number) => {
    if (off + len > buf.length) throw new Error('Truncated binary QR payload.');
    const slice = buf.subarray(off, off + len);
    off += len;
    return slice;
  };
  const readStr = () => dec.decode(readBytes(readByte()));

  const flags = readByte();
  const type: 'O' | 'A' = (flags & 1) === 1 ? 'A' : 'O';
  const setupCode = (flags >> 1) & 3;
  const setup = setupCode === 0 ? 'actpass' : setupCode === 1 ? 'active' : 'passive';
  const hasMid = (flags & 8) !== 0;
  const hasPort = (flags & 16) !== 0;

  const name = readStr();
  const id = readStr();
  const ufrag = readStr();
  const pwd = readStr();
  const fpBytes = readBytes(32);
  const fpHex = Array.from(fpBytes)
    .map((b) => b.toString(16).padStart(2, '0').toUpperCase())
    .join(':');

  const mid = hasMid ? readStr() : '0';
  const sctpPort = hasPort ? (readByte() << 8) | readByte() : 5000;

  const candCount = readByte();
  const candLines: string[] = [];
  for (let i = 0; i < candCount; i++) {
    const kind = readByte();
    let typCode = kind;
    let addr = '';
    if (kind < 3) {
      const ip = readBytes(4);
      addr = `${ip[0]}.${ip[1]}.${ip[2]}.${ip[3]}`;
    } else {
      typCode = readByte();
      addr = readStr();
    }
    const port = (readByte() << 8) | readByte();
    const typ = typCode === 0 ? 'host' : typCode === 1 ? 'srflx' : 'relay';
    const prio = typ === 'host' ? 2122260223 : typ === 'srflx' ? 1686052607 : 41885439;
    const raddrSuffix = typ === 'host' ? '' : ' raddr 0.0.0.0 rport 0';
    candLines.push(`a=candidate:${i + 1} 1 udp ${prio} ${addr} ${port} typ ${typ}${raddrSuffix}`);
  }

  const sdp = [
    'v=0',
    'o=- 1 2 IN IP4 127.0.0.1',
    's=-',
    't=0 0',
    `a=group:BUNDLE ${mid}`,
    'm=application 9 UDP/DTLS/SCTP webrtc-datachannel',
    'c=IN IP4 0.0.0.0',
    `a=ice-ufrag:${ufrag}`,
    `a=ice-pwd:${pwd}`,
    `a=fingerprint:sha-256 ${fpHex}`,
    `a=setup:${setup}`,
    `a=mid:${mid}`,
    `a=sctp-port:${sctpPort}`,
    'a=max-message-size:262144',
    ...candLines,
    'a=end-of-candidates',
  ].join('\r\n') + '\r\n';

  return { v: 1, t: type, n: name, id, s: sdp };
}

export async function encodeSignalPayload(payload: CompactSignalPayload): Promise<string> {
  const binary = packBinarySignal(payload);
  if (binary) {
    const compressed = await deflateBytes(binary);
    if (compressed && compressed.length + 2 < binary.length) {
      return 'D2:' + encodeBase45(compressed);
    }
    return 'D1:' + encodeBase45(binary);
  }

  // Fallback to deflated JSON if SDP has non-standard fingerprint format
  const jsonBytes = new TextEncoder().encode(JSON.stringify(payload));
  const compressed = await deflateBytes(jsonBytes);
  if (compressed) {
    return 'Z:' + uint8ToBase64Url(compressed);
  }
  return 'R:' + uint8ToBase64Url(jsonBytes);
}

export async function decodeSignalPayload(raw: string): Promise<CompactSignalPayload> {
  const trimmed = raw.trim();

  if (trimmed.startsWith('D1:')) {
    return unpackBinarySignal(decodeBase45(trimmed.slice(3)));
  }
  if (trimmed.startsWith('D2:')) {
    const inflated = await inflateBytes(decodeBase45(trimmed.slice(3)));
    return unpackBinarySignal(inflated);
  }

  let json = '';
  if (trimmed.startsWith('Z:')) {
    const inflated = await inflateBytes(base64UrlToUint8(trimmed.slice(2)));
    json = new TextDecoder().decode(inflated);
  } else if (trimmed.startsWith('R:')) {
    json = new TextDecoder().decode(base64UrlToUint8(trimmed.slice(2)));
  } else {
    throw new Error('Unrecognized QR pairing format.');
  }

  const parsed = JSON.parse(json) as CompactSignalPayload;
  if (!parsed || parsed.v !== 1 || !parsed.s || (parsed.t !== 'O' && parsed.t !== 'A')) {
    throw new Error('Invalid Dreidel QR code.');
  }
  return parsed;
}

function waitForIceGathering(pc: RTCPeerConnection, timeoutMs = 1100): Promise<void> {
  if (pc.iceGatheringState === 'complete') return Promise.resolve();
  return new Promise((resolve) => {
    let settled = false;
    let firstCandTimer = 0;
    const finish = () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(firstCandTimer);
      pc.removeEventListener('icegatheringstatechange', onState);
      pc.removeEventListener('icecandidate', onCand);
      resolve();
    };
    const onState = () => {
      if (pc.iceGatheringState === 'complete') finish();
    };
    const onCand = (ev: RTCPeerConnectionIceEvent) => {
      if (!ev.candidate) {
        finish();
      } else if (!firstCandTimer) {
        // Wait up to 550ms after first candidate so STUN srflx arrives alongside host candidates
        firstCandTimer = window.setTimeout(finish, 550);
      }
    };
    pc.addEventListener('icegatheringstatechange', onState);
    pc.addEventListener('icecandidate', onCand);
    window.setTimeout(finish, timeoutMs);
  });
}

export interface HostPeerSlot {
  slotId: string;
  peerId: string | null;
  peerName: string;
  status: 'creating_offer' | 'awaiting_answer' | 'connecting' | 'connected' | 'disconnected';
  offerCode: string;
  pc: RTCPeerConnection;
  channel: RTCDataChannel | null;
}

export class P2PHostSession {
  public readonly hostId: string;
  public readonly hostName: string;
  private slots = new Map<string, HostPeerSlot>();
  private onMessageCb: (peerId: string, msg: P2PMessage) => void;
  private onPeersChangedCb: (slots: HostPeerSlot[]) => void;
  private onPeerConnectedCb?: (peerId: string, peerName: string) => void;

  constructor(
    hostId: string,
    hostName: string,
    onMessage: (peerId: string, msg: P2PMessage) => void,
    onPeersChanged: (slots: HostPeerSlot[]) => void,
    onPeerConnected?: (peerId: string, peerName: string) => void
  ) {
    this.hostId = hostId;
    this.hostName = hostName;
    this.onMessageCb = onMessage;
    this.onPeersChangedCb = onPeersChanged;
    this.onPeerConnectedCb = onPeerConnected;
  }

  public getSlots(): HostPeerSlot[] {
    return Array.from(this.slots.values());
  }

  private notify(): void {
    this.onPeersChangedCb(this.getSlots());
  }

  public async createInviteSlot(): Promise<HostPeerSlot> {
    if (typeof RTCPeerConnection === 'undefined') {
      throw new Error('Peer-to-peer WebRTC is not available in this browser.');
    }
    const slotId = `slot_${Math.random().toString(36).slice(2, 8)}`;
    const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
    const channel = pc.createDataChannel('dreidel', { ordered: true });

    const slot: HostPeerSlot = {
      slotId,
      peerId: null,
      peerName: 'Pending Guest',
      status: 'creating_offer',
      offerCode: '',
      pc,
      channel,
    };

    this.slots.set(slotId, slot);
    this.wireChannel(slot, channel);

    const handleDisconnect = () => {
      if (slot.status === 'connected' || slot.status === 'connecting') {
        slot.status = 'disconnected';
        this.notify();
      }
    };

    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed' || pc.connectionState === 'disconnected') {
        handleDisconnect();
      }
    };
    pc.oniceconnectionstatechange = () => {
      if (pc.iceConnectionState === 'failed' || pc.iceConnectionState === 'closed') {
        handleDisconnect();
      }
    };

    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    await waitForIceGathering(pc, 1100);

    const localSdp = pc.localDescription?.sdp;
    if (!localSdp) throw new Error('Failed to generate WebRTC offer.');

    slot.offerCode = await encodeSignalPayload({
      v: 1,
      t: 'O',
      n: this.hostName,
      id: this.hostId,
      s: localSdp,
    });
    slot.status = 'awaiting_answer';
    this.notify();
    return slot;
  }

  private wireChannel(slot: HostPeerSlot, channel: RTCDataChannel): void {
    const handleOpen = () => {
      slot.status = 'connected';
      this.notify();
      if (slot.peerId) {
        this.onPeerConnectedCb?.(slot.peerId, slot.peerName);
      }
    };
    if (channel.readyState === 'open') {
      handleOpen();
    } else {
      channel.onopen = handleOpen;
    }
    channel.onclose = () => {
      slot.status = 'disconnected';
      this.notify();
    };
    channel.onmessage = (ev) => {
      try {
        const msg = JSON.parse(String(ev.data)) as P2PMessage;
        if (msg.type === 'HELLO') {
          slot.peerId = msg.playerId;
          slot.peerName = msg.name;
          this.notify();
        }
        if (slot.peerId) {
          this.onMessageCb(slot.peerId, msg);
        }
      } catch {
        // ignore malformed packet
      }
    };
  }

  public async acceptGuestAnswer(slotId: string, rawAnswerCode: string): Promise<void> {
    const slot = this.slots.get(slotId);
    if (!slot) throw new Error('Invite slot no longer exists.');

    const payload = await decodeSignalPayload(rawAnswerCode);
    if (payload.t !== 'A') {
      throw new Error('Expected a Guest Reply QR code, not a Host Invite QR.');
    }

    slot.peerId = payload.id;
    slot.peerName = payload.n;
    slot.status = 'connecting';
    this.notify();

    await slot.pc.setRemoteDescription({
      type: 'answer',
      sdp: payload.s,
    });
  }

  public removeSlot(slotId: string): void {
    const slot = this.slots.get(slotId);
    if (slot) {
      try {
        slot.channel?.close();
        slot.pc.close();
      } catch {
        // ignore
      }
      this.slots.delete(slotId);
      this.notify();
    }
  }

  public broadcast(msg: P2PMessage): void {
    const serialized = JSON.stringify(msg);
    for (const slot of this.slots.values()) {
      if (slot.channel && slot.channel.readyState === 'open') {
        slot.channel.send(serialized);
      }
    }
  }

  public sendToPeer(peerId: string, msg: P2PMessage): void {
    const serialized = JSON.stringify(msg);
    for (const slot of this.slots.values()) {
      if (slot.peerId === peerId && slot.channel && slot.channel.readyState === 'open') {
        slot.channel.send(serialized);
      }
    }
  }

  public dispose(): void {
    for (const slotId of Array.from(this.slots.keys())) {
      this.removeSlot(slotId);
    }
  }
}

export class P2PGuestSession {
  public readonly peerId: string;
  public readonly peerName: string;
  public hostName = 'Host';
  private pc: RTCPeerConnection | null = null;
  private channel: RTCDataChannel | null = null;
  private onMessageCb: (msg: P2PMessage) => void;
  private onStatusChangeCb: (status: 'connecting' | 'connected' | 'disconnected') => void;

  constructor(
    peerId: string,
    peerName: string,
    onMessage: (msg: P2PMessage) => void,
    onStatusChange: (status: 'connecting' | 'connected' | 'disconnected') => void
  ) {
    this.peerId = peerId;
    this.peerName = peerName;
    this.onMessageCb = onMessage;
    this.onStatusChangeCb = onStatusChange;
  }

  public async acceptOfferAndCreateAnswer(rawOfferCode: string): Promise<{ answerCode: string; hostName: string }> {
    const payload = await decodeSignalPayload(rawOfferCode);
    if (payload.t !== 'O') {
      throw new Error('Expected a Host Invite QR code, not a Reply QR.');
    }

    this.hostName = payload.n;
    this.dispose();

    const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
    this.pc = pc;

    let receivedAnyMessage = false;
    pc.ondatachannel = (ev) => {
      const ch = ev.channel;
      this.channel = ch;

      const handleOpen = () => {
        this.onStatusChangeCb('connected');
        this.send({ type: 'HELLO', playerId: this.peerId, name: this.peerName });
        window.setTimeout(() => {
          if (!receivedAnyMessage && this.channel?.readyState === 'open') {
            this.send({ type: 'HELLO', playerId: this.peerId, name: this.peerName });
          }
        }, 350);
      };

      if (ch.readyState === 'open') {
        handleOpen();
      } else {
        ch.onopen = handleOpen;
      }

      ch.onclose = () => {
        this.onStatusChangeCb('disconnected');
      };
      ch.onmessage = (msgEv) => {
        receivedAnyMessage = true;
        try {
          const msg = JSON.parse(String(msgEv.data)) as P2PMessage;
          this.onMessageCb(msg);
        } catch {
          // ignore
        }
      };
    };

    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'disconnected' || pc.connectionState === 'failed' || pc.connectionState === 'closed') {
        this.onStatusChangeCb('disconnected');
      }
    };
    pc.oniceconnectionstatechange = () => {
      if (pc.iceConnectionState === 'failed' || pc.iceConnectionState === 'closed') {
        this.onStatusChangeCb('disconnected');
      }
    };

    await pc.setRemoteDescription({
      type: 'offer',
      sdp: payload.s,
    });

    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    await waitForIceGathering(pc, 1100);

    const localSdp = pc.localDescription?.sdp;
    if (!localSdp) throw new Error('Failed to generate WebRTC answer.');

    this.onStatusChangeCb('connecting');

    const answerCode = await encodeSignalPayload({
      v: 1,
      t: 'A',
      n: this.peerName,
      id: this.peerId,
      s: localSdp,
    });

    return { answerCode, hostName: payload.n };
  }

  public send(msg: P2PMessage): void {
    if (this.channel && this.channel.readyState === 'open') {
      this.channel.send(JSON.stringify(msg));
    }
  }

  public dispose(): void {
    try {
      this.channel?.close();
      this.pc?.close();
    } catch {
      // ignore
    }
    this.channel = null;
    this.pc = null;
  }
}
