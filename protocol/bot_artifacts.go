package protocol

import (
	"errors"
	"strconv"
	"strings"
	"time"
)

const BotArtifactsPath = "/v1/bots/{bot}/artifacts"
const BotArtifactPageSize = 24

type BotArtifactPage struct {
	Items []BotArtifact `json:"items"`
	Next  string        `json:"next,omitempty"`
}

type BotArtifact struct {
	ID        string         `json:"id"`
	Title     string         `json:"title"`
	UpdatedAt time.Time      `json:"updated_at"`
	SourceKey string         `json:"source_key,omitempty"`
	Widget    *ArtifactEvent `json:"widget,omitempty"`
}

type ArtifactCursor struct {
	At time.Time
	ID string
}

func ParseArtifactCursor(raw string) (ArtifactCursor, error) {
	if raw == "" {
		return ArtifactCursor{At: time.Date(9999, 1, 1, 0, 0, 0, 0, time.UTC)}, nil
	}
	stamp, id, _ := strings.Cut(raw, ".")
	us, err := strconv.ParseInt(stamp, 10, 64)
	at := time.UnixMicro(us).UTC()
	if err != nil || id == "" || len(id) > 128 || strings.IndexByte(id, 0) >= 0 || us <= 0 || at.Year() > 9999 {
		return ArtifactCursor{}, errors.New("invalid artifact cursor")
	}
	return ArtifactCursor{At: at, ID: id}, nil
}

func BotArtifacts(items []BotArtifact) BotArtifactPage {
	if len(items) <= BotArtifactPageSize {
		return BotArtifactPage{Items: items}
	}
	last := items[BotArtifactPageSize-1]
	return BotArtifactPage{Items: items[:BotArtifactPageSize], Next: strconv.FormatInt(last.UpdatedAt.UnixMicro(), 10) + "." + last.ID}
}
