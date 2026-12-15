package protocol

import (
	"errors"
	"fmt"
	"net/url"
	"strconv"
	"strings"
	"time"
)

type ThreadPage struct {
	Limit   int
	After   time.Time
	AfterID string
}

func ParseThreadPage(limit, cursor string) (ThreadPage, error) {
	var page ThreadPage
	if raw := strings.TrimSpace(limit); raw != "" {
		n, err := strconv.Atoi(raw)
		if err != nil || n < 1 || n > 200 {
			return ThreadPage{}, errors.New("limit must be between 1 and 200")
		}
		page.Limit = n
	}
	if cursor != "" {
		timestamp, id, ok := strings.Cut(cursor, ":")
		ms, err := strconv.ParseInt(timestamp, 10, 64)
		if !ok || err != nil || id == "" || page.Limit == 0 {
			return ThreadPage{}, errors.New("cursor must be a timestamp and thread ID, with a limit")
		}
		page.After = time.UnixMilli(ms)
		page.AfterID = id
	}
	return page, nil
}

func ThreadCursor(at time.Time, id string) string {
	return fmt.Sprintf("%d:%s", at.UnixMilli(), id)
}

type ThreadFilter struct {
	ThreadPage
	SpaceID         string
	Query           string
	ParentID        string
	ParentOnly      bool
	RootOnly        bool
	Runtime         string
	IncludeChildren bool
	SourceType      string
	SourceID        string
	IncludeSourced  bool
	Archived        bool
	UpdatedSince    time.Time
}

func ParseThreadFilter(query url.Values) (ThreadFilter, error) {
	page, err := ParseThreadPage(query.Get("limit"), query.Get("cursor"))
	if err != nil {
		return ThreadFilter{}, err
	}
	filter := ThreadFilter{
		ThreadPage:      page,
		SpaceID:         strings.TrimSpace(query.Get("space_id")),
		Query:           strings.TrimSpace(query.Get("q")),
		ParentID:        query.Get("parent_id"),
		ParentOnly:      query.Has("parent_id"),
		RootOnly:        query.Get("root") == "true",
		Runtime:         query.Get("runtime"),
		IncludeChildren: query.Get("include_children") != "false",
		SourceType:      query.Get("source_type"),
		SourceID:        query.Get("source_id"),
		IncludeSourced:  query.Get("include_sourced") == "true",
		Archived:        query.Get("archived") == "true",
	}
	if raw := strings.TrimSpace(query.Get("updated_since")); raw != "" {
		filter.UpdatedSince, err = time.Parse(time.RFC3339, raw)
		if err != nil {
			return ThreadFilter{}, fmt.Errorf("updated_since must be RFC3339: %w", err)
		}
	}
	return filter, nil
}
