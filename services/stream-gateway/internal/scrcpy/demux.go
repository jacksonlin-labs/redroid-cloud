package scrcpy

import (
	"encoding/binary"
	"fmt"
)

const (
	CodecH264 uint32 = 0x68323634
	CodecRaw  uint32 = 0x00726177

	flagSession uint64 = 1 << 63
	flagConfig  uint64 = 1 << 62
	flagKey     uint64 = 1 << 61
	ptsMask     uint64 = flagKey - 1

	maxPacketBytes = 8 << 20
)

// VideoPacket is one scrcpy v4.1 media packet after the 12-byte frame header.
// A config packet is SPS/PPS and is not a picture.
type VideoPacket struct {
	Config   bool
	KeyFrame bool
	PTS      uint64
	Data     []byte
}

// SessionInfo is the size carried by a session meta (bit 63 of the header word).
type SessionInfo struct {
	Width  uint32
	Height uint32
}

// AudioPacket is one raw (or otherwise) audio frame.
type AudioPacket struct {
	Config bool
	PTS    uint64
	Data   []byte
}

// VideoDemuxer parses the video socket byte stream: codec id, then session
// metas and frame packets. Feed may be called with arbitrary chunk sizes.
type VideoDemuxer struct {
	buf    []byte
	codec  uint32
	haveID bool
}

// AudioDemuxer parses the audio socket byte stream: codec id, then frames.
type AudioDemuxer struct {
	buf    []byte
	codec  uint32
	haveID bool
}

func (d *VideoDemuxer) Feed(chunk []byte) ([]any, error) {
	d.buf = append(d.buf, chunk...)
	var out []any
	for {
		if !d.haveID {
			if len(d.buf) < 4 {
				return out, nil
			}
			d.codec = binary.BigEndian.Uint32(d.buf[:4])
			d.buf = d.buf[4:]
			d.haveID = true
			if d.codec == 0 || d.codec == 1 {
				return nil, fmt.Errorf("scrcpy video stream disabled: codec %d", d.codec)
			}
			if d.codec != CodecH264 {
				return nil, fmt.Errorf("scrcpy video codec %08x is not h264", d.codec)
			}
		}
		ev, ok, err := takeFrame(&d.buf, true)
		if err != nil || !ok {
			return out, err
		}
		out = append(out, ev)
	}
}

func (d *AudioDemuxer) Feed(chunk []byte) ([]AudioPacket, error) {
	d.buf = append(d.buf, chunk...)
	var out []AudioPacket
	for {
		if !d.haveID {
			if len(d.buf) < 4 {
				return out, nil
			}
			d.codec = binary.BigEndian.Uint32(d.buf[:4])
			d.buf = d.buf[4:]
			d.haveID = true
			if d.codec == 0 || d.codec == 1 {
				return nil, fmt.Errorf("scrcpy audio stream disabled: codec %d", d.codec)
			}
			if d.codec != CodecRaw {
				return nil, fmt.Errorf("scrcpy audio codec %08x is not raw", d.codec)
			}
		}
		ev, ok, err := takeFrame(&d.buf, false)
		if err != nil || !ok {
			return out, err
		}
		pkt, ok := ev.(AudioPacket)
		if !ok {
			return nil, fmt.Errorf("scrcpy audio session meta is not a frame")
		}
		out = append(out, pkt)
	}
}

func takeFrame(buf *[]byte, video bool) (any, bool, error) {
	if len(*buf) < 12 {
		return nil, false, nil
	}
	header := (*buf)[:12]
	word := binary.BigEndian.Uint64(header[:8])
	rest := binary.BigEndian.Uint32(header[8:])
	if word&flagSession != 0 {
		if !video {
			return nil, false, fmt.Errorf("scrcpy audio packet has session flag")
		}
		*buf = (*buf)[12:]
		return SessionInfo{Width: uint32(word), Height: rest}, true, nil
	}
	size := int(rest)
	if size < 0 || size > maxPacketBytes {
		return nil, false, fmt.Errorf("scrcpy packet size %d", size)
	}
	if len(*buf) < 12+size {
		return nil, false, nil
	}
	payload := append([]byte(nil), (*buf)[12:12+size]...)
	*buf = (*buf)[12+size:]
	config := word&flagConfig != 0
	key := word&flagKey != 0
	pts := word & ptsMask
	if config {
		pts = 0
		key = false
	}
	if video {
		return VideoPacket{Config: config, KeyFrame: key, PTS: pts, Data: payload}, true, nil
	}
	return AudioPacket{Config: config, PTS: pts, Data: payload}, true, nil
}
