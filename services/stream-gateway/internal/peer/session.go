package peer

import (
	"context"
	"errors"
	"fmt"
	"log"
	"net"
	"sync"
	"time"

	"github.com/pion/ice/v4"
	"github.com/pion/rtcp"
	"github.com/pion/webrtc/v4"
	"github.com/pion/webrtc/v4/pkg/media"

	"github.com/jacksonlin-labs/redroid-cloud/stream-gateway/internal/bridge"
	gwmedia "github.com/jacksonlin-labs/redroid-cloud/stream-gateway/internal/media"
	"github.com/jacksonlin-labs/redroid-cloud/stream-gateway/internal/rcinput"
	"github.com/jacksonlin-labs/redroid-cloud/stream-gateway/internal/scrcpy"
)

const h264Fmtp = "level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f"

type StartInput struct {
	OfferSDP string
	// Audio asks for an Opus track; the bridge reports whether the device
	// captures audio (Android 11+).
	Audio    bool
	Socket   *bridge.Socket
	OnEnded  func(reason string)
	ICEWait  time.Duration
	FailWait time.Duration
}

type StartResult struct {
	Answer string
	Epoch  uint16
	Width  uint16
	Height uint16
	Stop   func(reason string)
	// AudioEnabled is true when an Opus track is part of the answer.
	AudioEnabled bool
}

type Engine struct {
	api *webrtc.API
	udp *net.UDPConn
}

func NewEngine(bindIP, publicIP string, port int) (*Engine, error) {
	ip := net.ParseIP(bindIP)
	if ip == nil {
		return nil, fmt.Errorf("ice bind ip %q", bindIP)
	}
	udp, err := net.ListenUDP("udp4", &net.UDPAddr{IP: ip, Port: port})
	if err != nil {
		return nil, fmt.Errorf("ice udp: %w", err)
	}
	mux := ice.NewUDPMuxDefault(ice.UDPMuxParams{UDPConn: udp})
	var se webrtc.SettingEngine
	se.SetICEUDPMux(mux)
	se.SetNAT1To1IPs([]string{publicIP}, webrtc.ICECandidateTypeHost)
	se.SetNetworkTypes([]webrtc.NetworkType{webrtc.NetworkTypeUDP4})
	se.SetIncludeLoopbackCandidate(true)
	m := &webrtc.MediaEngine{}
	if err := m.RegisterCodec(webrtc.RTPCodecParameters{
		RTPCodecCapability: webrtc.RTPCodecCapability{
			MimeType:    webrtc.MimeTypeH264,
			ClockRate:   90000,
			SDPFmtpLine: h264Fmtp,
			RTCPFeedback: []webrtc.RTCPFeedback{
				{Type: "goog-remb"},
				{Type: "ccm", Parameter: "fir"},
				{Type: "nack"},
				{Type: "nack", Parameter: "pli"},
			},
		},
		PayloadType: 102,
	}, webrtc.RTPCodecTypeVideo); err != nil {
		_ = udp.Close()
		return nil, fmt.Errorf("h264 codec: %w", err)
	}
	if err := m.RegisterCodec(webrtc.RTPCodecParameters{
		RTPCodecCapability: webrtc.RTPCodecCapability{
			MimeType:    webrtc.MimeTypeOpus,
			ClockRate:   gwmedia.AudioSampleRate,
			Channels:    gwmedia.AudioChannels,
			SDPFmtpLine: "minptime=10;useinbandfec=1",
		},
		PayloadType: 111,
	}, webrtc.RTPCodecTypeAudio); err != nil {
		_ = udp.Close()
		return nil, fmt.Errorf("opus codec: %w", err)
	}
	api := webrtc.NewAPI(webrtc.WithMediaEngine(m), webrtc.WithSettingEngine(se))
	return &Engine{api: api, udp: udp}, nil
}

func (e *Engine) Close() error {
	return e.udp.Close()
}

func (e *Engine) Start(ctx context.Context, in StartInput) (StartResult, error) {
	if in.ICEWait == 0 {
		in.ICEWait = 15 * time.Second
	}
	if in.FailWait == 0 {
		in.FailWait = 10 * time.Second
	}
	sessionCtx, cancel := context.WithCancel(context.Background())
	events := make(chan any, 64)
	errc := make(chan error, 1)
	// Audio has its own queue so a slow encoder can never hold up video;
	// when it is full, audio is dropped.
	var audioIn chan []byte
	var opusEnc gwmedia.OpusEncoder
	if in.Audio {
		enc, err := gwmedia.NewOpusEncoder()
		if err != nil {
			log.Printf("stream-gateway: audio off: %v", err)
		} else {
			opusEnc = enc
			audioIn = make(chan []byte, 64)
		}
	}
	go func() {
		errc <- readBridge(sessionCtx, in.Socket, events, audioIn)
	}()

	info, err := waitSession(ctx, events, errc)
	if err != nil {
		cancel()
		_ = in.Socket.Close()
		return StartResult{}, err
	}
	if info.Width > 65535 || info.Height > 65535 || info.Width == 0 || info.Height == 0 {
		cancel()
		_ = in.Socket.Close()
		return StartResult{}, fmt.Errorf("video size %dx%d", info.Width, info.Height)
	}

	pc, err := e.api.NewPeerConnection(webrtc.Configuration{})
	if err != nil {
		cancel()
		_ = in.Socket.Close()
		return StartResult{}, fmt.Errorf("peer connection: %w", err)
	}
	track, err := webrtc.NewTrackLocalStaticSample(webrtc.RTPCodecCapability{
		MimeType:    webrtc.MimeTypeH264,
		ClockRate:   90000,
		SDPFmtpLine: h264Fmtp,
	}, "video", "redroid")
	if err != nil {
		cancel()
		_ = pc.Close()
		_ = in.Socket.Close()
		return StartResult{}, fmt.Errorf("video track: %w", err)
	}
	sender, err := pc.AddTrack(track)
	if err != nil {
		cancel()
		_ = pc.Close()
		_ = in.Socket.Close()
		return StartResult{}, fmt.Errorf("add track: %w", err)
	}
	var audioTrack *webrtc.TrackLocalStaticSample
	if opusEnc != nil {
		audioTrack, err = webrtc.NewTrackLocalStaticSample(webrtc.RTPCodecCapability{
			MimeType:  webrtc.MimeTypeOpus,
			ClockRate: gwmedia.AudioSampleRate,
			Channels:  gwmedia.AudioChannels,
		}, "audio", "redroid")
		if err != nil {
			cancel()
			_ = pc.Close()
			_ = in.Socket.Close()
			return StartResult{}, fmt.Errorf("audio track: %w", err)
		}
		audioSender, err := pc.AddTrack(audioTrack)
		if err != nil {
			cancel()
			_ = pc.Close()
			_ = in.Socket.Close()
			return StartResult{}, fmt.Errorf("add audio track: %w", err)
		}
		go drainRTCP(sessionCtx, audioSender)
	}

	tr := rcinput.NewTranslator()
	var tmu sync.Mutex
	epoch := tr.SetVideoSize(uint16(info.Width), uint16(info.Height))
	meta := rcinput.VideoMeta{Epoch: epoch, Width: uint16(info.Width), Height: uint16(info.Height)}
	var metaMu sync.Mutex
	var inputDC *webrtc.DataChannel
	var dcMu sync.Mutex

	sendMeta := func() {
		metaMu.Lock()
		current := meta
		metaMu.Unlock()
		dcMu.Lock()
		dc := inputDC
		dcMu.Unlock()
		if dc != nil && dc.ReadyState() == webrtc.DataChannelStateOpen {
			_ = dc.Send(rcinput.Encode(current))
		}
	}
	var released sync.Once
	release := func() {
		released.Do(func() {
			tmu.Lock()
			ups := tr.ReleaseAll()
			tmu.Unlock()
			for _, up := range ups {
				_ = in.Socket.WriteControl(context.Background(), up)
			}
		})
	}

	pc.OnDataChannel(func(dc *webrtc.DataChannel) {
		if dc.Label() != "input" {
			_ = dc.Close()
			return
		}
		dcMu.Lock()
		inputDC = dc
		dcMu.Unlock()
		dc.OnOpen(func() { sendMeta() })
		dc.OnClose(func() { release() })
		dc.OnMessage(func(msg webrtc.DataChannelMessage) {
			handleInput(sessionCtx, dc, in.Socket, tr, &tmu, msg.Data)
		})
	})

	var endOnce sync.Once
	end := func(reason string) {
		endOnce.Do(func() {
			dcMu.Lock()
			dc := inputDC
			dcMu.Unlock()
			if dc != nil && dc.ReadyState() == webrtc.DataChannelStateOpen {
				_ = dc.Send(rcinput.Encode(rcinput.SessionEnded{Reason: reason}))
			}
			release()
			cancel()
			_ = pc.Close()
			_ = in.Socket.Close()
			if in.OnEnded != nil {
				in.OnEnded(reason)
			}
		})
	}

	var pendingMu sync.Mutex
	var pending *media.Sample
	connected := false
	if audioTrack != nil {
		go encodeAudio(sessionCtx, audioIn, opusEnc, func(packet []byte) {
			pendingMu.Lock()
			live := connected
			pendingMu.Unlock()
			if !live {
				return
			}
			_ = audioTrack.WriteSample(media.Sample{Data: packet, Duration: gwmedia.OpusFrame})
		})
	}
	writeSample := func(sample media.Sample, key bool) {
		pendingMu.Lock()
		defer pendingMu.Unlock()
		if !connected {
			if key {
				copied := append([]byte(nil), sample.Data...)
				pending = &media.Sample{Data: copied, Duration: sample.Duration}
			}
			return
		}
		_ = gwmedia.Write(track, gwmedia.Sample{Data: sample.Data, Duration: sample.Duration})
	}

	pc.OnConnectionStateChange(func(state webrtc.PeerConnectionState) {
		switch state {
		case webrtc.PeerConnectionStateConnected:
			pendingMu.Lock()
			connected = true
			sample := pending
			pending = nil
			pendingMu.Unlock()
			if sample != nil {
				_ = gwmedia.Write(track, gwmedia.Sample{Data: sample.Data, Duration: sample.Duration})
			}
		case webrtc.PeerConnectionStateFailed:
			end("DEVICE_UNAVAILABLE")
		case webrtc.PeerConnectionStateDisconnected:
			go func() {
				timer := time.NewTimer(in.FailWait)
				defer timer.Stop()
				select {
				case <-sessionCtx.Done():
				case <-timer.C:
					if pc.ConnectionState() == webrtc.PeerConnectionStateDisconnected {
						end("DEVICE_UNAVAILABLE")
					}
				}
			}()
		}
	})

	go func() {
		timer := time.NewTimer(in.ICEWait)
		defer timer.Stop()
		select {
		case <-sessionCtx.Done():
		case <-timer.C:
			state := pc.ICEConnectionState()
			if state != webrtc.ICEConnectionStateConnected && state != webrtc.ICEConnectionStateCompleted {
				end("DEVICE_UNAVAILABLE")
			}
		}
	}()

	go readPLI(sessionCtx, sender, in.Socket, tr, &tmu)

	asm := &gwmedia.Assembler{}
	go pump(sessionCtx, events, errc, in.Socket, asm, tr, &tmu, &meta, &metaMu, sendMeta, func(b []byte) {
		dcMu.Lock()
		dc := inputDC
		dcMu.Unlock()
		if dc != nil && dc.ReadyState() == webrtc.DataChannelStateOpen {
			_ = dc.Send(b)
		}
	}, writeSample, end)

	if err := pc.SetRemoteDescription(webrtc.SessionDescription{Type: webrtc.SDPTypeOffer, SDP: in.OfferSDP}); err != nil {
		end("DEVICE_UNAVAILABLE")
		return StartResult{}, fmt.Errorf("remote offer: %w", err)
	}
	answer, err := pc.CreateAnswer(nil)
	if err != nil {
		end("DEVICE_UNAVAILABLE")
		return StartResult{}, fmt.Errorf("answer: %w", err)
	}
	gathered := webrtc.GatheringCompletePromise(pc)
	if err := pc.SetLocalDescription(answer); err != nil {
		end("DEVICE_UNAVAILABLE")
		return StartResult{}, fmt.Errorf("local answer: %w", err)
	}
	select {
	case <-gathered:
	case <-ctx.Done():
		end("DEVICE_UNAVAILABLE")
		return StartResult{}, fmt.Errorf("ice gather: %w", ctx.Err())
	}
	local := pc.LocalDescription()
	if local == nil {
		end("DEVICE_UNAVAILABLE")
		return StartResult{}, fmt.Errorf("missing local description")
	}
	return StartResult{
		Answer: local.SDP,
		Epoch:  epoch,
		Width:  uint16(info.Width),
		Height: uint16(info.Height),
		Stop:   end,

		AudioEnabled: audioTrack != nil,
	}, nil
}

func waitSession(ctx context.Context, events <-chan any, errc <-chan error) (scrcpy.SessionInfo, error) {
	for {
		select {
		case <-ctx.Done():
			return scrcpy.SessionInfo{}, fmt.Errorf("video header: %w", ctx.Err())
		case err := <-errc:
			if err == nil {
				err = fmt.Errorf("bridge socket closed")
			}
			return scrcpy.SessionInfo{}, err
		case ev := <-events:
			info, ok := ev.(scrcpy.SessionInfo)
			if !ok {
				continue
			}
			return info, nil
		}
	}
}

func readBridge(ctx context.Context, sock *bridge.Socket, events chan<- any, audioOut chan<- []byte) error {
	video := &scrcpy.VideoDemuxer{}
	audio := &scrcpy.AudioDemuxer{}
	var control []byte
	for {
		ch, payload, err := sock.Read(ctx)
		if err != nil {
			if ctx.Err() != nil {
				return nil
			}
			return err
		}
		switch ch {
		case 0x00:
			evs, err := video.Feed(payload)
			if err != nil {
				return err
			}
			for _, ev := range evs {
				select {
				case events <- ev:
				case <-ctx.Done():
					return nil
				}
			}
		case 0x01:
			packets, err := audio.Feed(payload)
			if err != nil {
				return err
			}
			if audioOut == nil {
				continue
			}
			for _, p := range packets {
				if p.Config || len(p.Data) == 0 {
					continue
				}
				select {
				case audioOut <- p.Data:
				default: // encoder behind: drop audio, never block video
				}
			}
		case 0x02:
			control = append(control, payload...)
			for len(control) > 0 {
				n, _, err := scrcpy.DecodeDeviceMessage(control)
				if err != nil {
					return err
				}
				if n == 0 {
					break
				}
				msg := append([]byte(nil), control[:n]...)
				control = control[n:]
				select {
				case events <- deviceMsg(msg):
				case <-ctx.Done():
					return nil
				}
			}
		case 0x7f:
			reason, err := bridge.ParseClosed(payload)
			if err != nil {
				return err
			}
			return &bridge.Closed{Reason: reason}
		default:
			return fmt.Errorf("unknown mux channel %d", ch)
		}
	}
}

type deviceMsg []byte

func pump(
	ctx context.Context,
	events <-chan any,
	errc <-chan error,
	sock *bridge.Socket,
	asm *gwmedia.Assembler,
	tr *rcinput.Translator,
	tmu *sync.Mutex,
	meta *rcinput.VideoMeta,
	metaMu *sync.Mutex,
	sendMeta func(),
	sendDC func([]byte),
	writeSample func(media.Sample, bool),
	end func(string),
) {
	for {
		select {
		case <-ctx.Done():
			return
		case err := <-errc:
			if err == nil || ctx.Err() != nil {
				return
			}
			var closed *bridge.Closed
			if errors.As(err, &closed) {
				end(closed.Reason)
				return
			}
			// The reason sent to the App stays generic; the cause goes to the
			// journal so a relay failure is not mistaken for scrcpy exiting.
			log.Printf("stream-gateway: bridge relay ended: %v", err)
			end("SCRCPY_EXITED")
			return
		case ev := <-events:
			switch v := ev.(type) {
			case scrcpy.SessionInfo:
				if v.Width == 0 || v.Height == 0 || v.Width > 65535 || v.Height > 65535 {
					end("SCRCPY_EXITED")
					return
				}
				tmu.Lock()
				epoch := tr.SetVideoSize(uint16(v.Width), uint16(v.Height))
				tmu.Unlock()
				metaMu.Lock()
				*meta = rcinput.VideoMeta{Epoch: epoch, Width: uint16(v.Width), Height: uint16(v.Height)}
				metaMu.Unlock()
				sendMeta()
			case scrcpy.VideoPacket:
				sample, ok := asm.AccessUnit(v)
				if ok {
					writeSample(media.Sample{Data: sample.Data, Duration: sample.Duration}, v.KeyFrame)
				}
			case deviceMsg:
				tmu.Lock()
				reply, err := tr.OnDeviceMessage([]byte(v))
				outbox := tr.TakeOutbox()
				tmu.Unlock()
				if err != nil {
					continue
				}
				if reply != nil {
					sendDC(reply)
				}
				for _, msg := range outbox {
					_ = sock.WriteControl(ctx, msg)
				}
			}
		}
	}
}

func handleInput(ctx context.Context, dc *webrtc.DataChannel, sock *bridge.Socket, tr *rcinput.Translator, tmu *sync.Mutex, data []byte) {
	msg, err := rcinput.Decode(data)
	if err != nil {
		var pe *rcinput.ProtocolError
		code := rcinput.CodeInvalid
		if errors.As(err, &pe) {
			code = pe.Code
		}
		_ = dc.Send(rcinput.Encode(rcinput.ErrorMsg{Code: code}))
		return
	}
	tmu.Lock()
	cmds, reply, err := tr.Translate(msg)
	outbox := tr.TakeOutbox()
	tmu.Unlock()
	if err != nil {
		var pe *rcinput.ProtocolError
		if errors.As(err, &pe) {
			_ = dc.Send(rcinput.Encode(rcinput.ErrorMsg{Code: pe.Code}))
		}
		return
	}
	for _, cmd := range cmds {
		_ = sock.WriteControl(ctx, cmd)
	}
	for _, cmd := range outbox {
		_ = sock.WriteControl(ctx, cmd)
	}
	if reply != nil {
		_ = dc.Send(reply)
	}
}

func readPLI(ctx context.Context, sender *webrtc.RTPSender, sock *bridge.Socket, tr *rcinput.Translator, tmu *sync.Mutex) {
	for {
		if ctx.Err() != nil {
			return
		}
		pkts, _, err := sender.ReadRTCP()
		if err != nil {
			return
		}
		for _, pkt := range pkts {
			switch pkt.(type) {
			case *rtcp.PictureLossIndication, *rtcp.FullIntraRequest:
				tmu.Lock()
				msg := tr.ResetVideo()
				tmu.Unlock()
				if msg != nil {
					_ = sock.WriteControl(ctx, msg)
				}
			}
		}
	}
}

// encodeAudio frames raw PCM into 20 ms chunks, encodes each to Opus, and
// hands the packets to write. It returns when ctx ends.
func encodeAudio(ctx context.Context, in <-chan []byte, enc gwmedia.OpusEncoder, write func([]byte)) {
	var framer gwmedia.PCMFramer
	logged := false
	for {
		select {
		case <-ctx.Done():
			return
		case pcm := <-in:
			for _, frame := range framer.Push(pcm) {
				packet, err := enc.Encode(frame)
				if err != nil {
					if !logged {
						log.Printf("stream-gateway: audio frame dropped: %v", err)
						logged = true
					}
					continue
				}
				write(packet)
			}
		}
	}
}

// drainRTCP reads a sender's RTCP so pion's interceptors keep running.
func drainRTCP(ctx context.Context, sender *webrtc.RTPSender) {
	buf := make([]byte, 1500)
	for ctx.Err() == nil {
		if _, _, err := sender.Read(buf); err != nil {
			return
		}
	}
}
