package tunnel

import (
	"encoding/base64"
	"errors"
	"fmt"
)

const (
	Text          = "text"
	Binary        = "binary"
	MaxFrameBytes = 2 << 20

	// RFC 6455 data opcodes.
	textFrame   = 1
	binaryFrame = 2
)

type Frame struct {
	TunnelID    string `json:"tunnel_id"`
	MessageType string `json:"message_type"`
	Data        string `json:"data"`
}

type Message struct {
	Opcode int
	Data   []byte
}

func Encode(tunnelID string, opcode int, payload []byte) (Frame, error) {
	if len(payload) > MaxFrameBytes {
		return Frame{}, errors.New("frame size limit exceeded")
	}
	switch opcode {
	case textFrame:
		return Frame{
			TunnelID:    tunnelID,
			MessageType: Text,
			Data:        string(payload),
		}, nil
	case binaryFrame:
		return Frame{
			TunnelID:    tunnelID,
			MessageType: Binary,
			Data:        base64.StdEncoding.EncodeToString(payload),
		}, nil
	default:
		return Frame{}, fmt.Errorf("unsupported websocket message type %d", opcode)
	}
}

func Decode(params Frame) (Message, error) {
	switch params.MessageType {
	case Text:
		if len(params.Data) > MaxFrameBytes {
			return Message{}, errors.New("frame size limit exceeded")
		}
		return Message{
			Opcode: textFrame,
			Data:   []byte(params.Data),
		}, nil
	case Binary:
		if len(params.Data) > base64.StdEncoding.EncodedLen(MaxFrameBytes) {
			return Message{}, errors.New("frame size limit exceeded")
		}
		decoded, err := base64.StdEncoding.DecodeString(params.Data)
		if err != nil {
			return Message{}, errors.New("invalid base64 frame payload")
		}
		if len(decoded) > MaxFrameBytes {
			return Message{}, errors.New("frame size limit exceeded")
		}
		return Message{
			Opcode: binaryFrame,
			Data:   decoded,
		}, nil
	default:
		return Message{}, fmt.Errorf("unsupported message_type %q", params.MessageType)
	}
}
