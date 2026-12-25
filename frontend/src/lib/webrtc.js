import { axiosInstance } from "./axios";

export class WebRtcConnection {
  constructor(onRemoteTrack, onConnectionState) {
    this.peer = null;
    this.localStream = null;
    this.pendingCandidates = [];
    this.closed = false;
    this.hasRelay = false;
    this.onRemoteTrack = onRemoteTrack;
    this.onConnectionState = onConnectionState;
  }

  async getIceServers() {
    try {
      const { data } = await axiosInstance.get("/calls/ice");
      const iceServers = data.iceServers || [];
      this.hasRelay = iceServers.some(({ urls }) => [urls].flat().some((url) => /^turns?:/.test(url)));
      return iceServers;
    } catch {
      return [{ urls: ["stun:stun.l.google.com:19302"] }];
    }
  }

  async startLocalStream() {
    if (this.localStream) return this.localStream;
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: true,
      video: { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } },
    });
    if (this.closed) {
      // The call ended while the permission prompt was open: do not leave the camera on.
      stream.getTracks().forEach((track) => track.stop());
      throw new Error("Call already ended");
    }
    this.localStream = stream;
    return this.localStream;
  }

  async createPeer() {
    if (this.peer) return this.peer;
    const iceServers = await this.getIceServers();
    if (this.closed) throw new Error("Call already ended");
    this.peer = new RTCPeerConnection({ iceServers });

    this.peer.oniceconnectionstatechange = () => {
      if (this.peer.iceConnectionState !== "failed") this.onConnectionState?.(this.peer.iceConnectionState);
    };
    // Chrome can leave iceConnectionState at "disconnected" for good; only connectionState reports the failure.
    this.peer.onconnectionstatechange = () => {
      if (this.peer.connectionState === "failed") this.onConnectionState?.("failed");
    };
    this.peer.ontrack = (event) => {
      const stream = event.streams[0] || new MediaStream([event.track]);
      this.onRemoteTrack?.(stream);
    };
    this.peer.onicecandidate = (event) => {
      if (event.candidate) this.onIceCandidate?.(event.candidate);
    };

    if (this.localStream) {
      this.localStream.getTracks().forEach((track) => this.peer.addTrack(track, this.localStream));
    }
    return this.peer;
  }

  setIceCandidateHandler(handler) {
    this.onIceCandidate = handler;
  }

  async createOffer(options) {
    const peer = await this.createPeer();
    const offer = await peer.createOffer(options);
    await peer.setLocalDescription(offer);
    return peer.localDescription.sdp;
  }

  async acceptOffer(sdp) {
    const peer = await this.createPeer();
    await peer.setRemoteDescription({ type: "offer", sdp });
    await this.flushCandidates();
    const answer = await peer.createAnswer();
    await peer.setLocalDescription(answer);
    return peer.localDescription.sdp;
  }

  async setAnswer(sdp) {
    if (!this.peer) return;
    await this.peer.setRemoteDescription({ type: "answer", sdp });
    await this.flushCandidates();
  }

  async addIceCandidate(candidate) {
    if (!candidate) return;
    if (!this.peer?.remoteDescription) {
      this.pendingCandidates.push(candidate);
      return;
    }
    await this.peer.addIceCandidate(candidate);
  }

  async flushCandidates() {
    if (!this.peer) return;
    const candidates = this.pendingCandidates.splice(0);
    for (const candidate of candidates) await this.peer.addIceCandidate(candidate);
  }

  hasLostConnection() {
    return ["disconnected", "failed"].includes(this.peer?.connectionState);
  }

  setMuted(muted) {
    this.localStream?.getAudioTracks().forEach((track) => { track.enabled = !muted; });
  }

  setCameraEnabled(enabled) {
    this.localStream?.getVideoTracks().forEach((track) => { track.enabled = enabled; });
  }

  close() {
    this.closed = true;
    this.localStream?.getTracks().forEach((track) => track.stop());
    this.localStream = null;
    this.pendingCandidates = [];
    if (this.peer) {
      this.peer.ontrack = null;
      this.peer.onicecandidate = null;
      this.peer.oniceconnectionstatechange = null;
      this.peer.onconnectionstatechange = null;
      this.peer.close();
    }
    this.peer = null;
  }
}
