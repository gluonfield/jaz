package sessionevents

import "github.com/gluonfield/jaz/protocol"

type (
	TextChunkCompaction = protocol.TextChunkCompaction
)

var (
	SplitTextEvent         = protocol.SplitTextEvent
	SplitTextEvents        = protocol.SplitTextEvents
	CompactTranscript      = protocol.CompactTranscript
	CompactTextChunks      = protocol.CompactTextChunks
	CompactTextSegments    = protocol.CompactTextSegments
	NeedsStorageCompaction = protocol.NeedsStorageCompaction
)
