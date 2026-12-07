package coordinator

import (
	"context"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/gluonfield/jaz/backend/internal/instructions"
	"github.com/gluonfield/jaz/backend/internal/memoryservice"
	"github.com/gluonfield/jaz/backend/internal/templates/jazplatform"
)

func cloudMemoryData(ctx context.Context, store instructions.Store, cloud *CloudScope) (*jazplatform.MemoryData, error) {
	longTerm, err := readInstruction(ctx, store, instructions.Key{
		OrgID:   cloud.OrgID,
		Scope:   instructions.ScopeUser,
		ScopeID: cloud.UserID,
		Kind:    instructions.KindLongTerm,
	})
	if err != nil {
		return nil, err
	}
	shortTerm, err := readInstruction(ctx, store, instructions.Key{
		OrgID:   cloud.OrgID,
		Scope:   instructions.ScopeUser,
		ScopeID: cloud.UserID,
		Kind:    instructions.KindShortTerm,
	})
	if err != nil {
		return nil, err
	}
	return &jazplatform.MemoryData{
		CloudDB:             true,
		LongTerm:            orEmpty(longTerm),
		ShortTerm:           orEmpty(shortTerm),
		ShortTermCharacters: utf8.RuneCountInString(shortTerm),
	}, nil
}

func memoryData(memoryRoot string, now time.Time) (*jazplatform.MemoryData, error) {
	if strings.TrimSpace(memoryRoot) == "" {
		return nil, nil
	}
	horizons, err := memoryservice.ReadHorizons(memoryRoot, now)
	if err != nil {
		return nil, err
	}
	return &jazplatform.MemoryData{
		Root:                strings.TrimSpace(memoryRoot),
		LongTerm:            orEmpty(horizons.LongTerm),
		ShortTerm:           orEmpty(horizons.ShortTerm),
		ShortTermCharacters: utf8.RuneCountInString(horizons.ShortTerm),
		TodayName:           horizons.TodayName,
		Today:               horizons.Today,
	}, nil
}

func orEmpty(content string) string {
	if content == "" {
		return "(empty)"
	}
	return content
}
