//go:build !opus

package media

// NewOpusEncoder is unavailable without the "opus" build tag; the gateway
// then streams video only.
func NewOpusEncoder() (OpusEncoder, error) {
	return nil, ErrOpusUnavailable
}
