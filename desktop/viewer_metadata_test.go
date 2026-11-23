package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"reflect"
	"testing"
)

func TestMissingViewerMetadataReturnsNoContent(t *testing.T) {
	app := &App{registry: &Registry{path: filepath.Join(t.TempDir(), stateFilename)}}
	response := httptest.NewRecorder()
	request := httptest.NewRequest(http.MethodGet, "/metadata?key=reading-position:book", nil)
	app.handleViewerMetadata(Document{ID: "document"}, response, request)
	if response.Code != http.StatusNoContent || response.Body.Len() != 0 {
		t.Fatalf("status=%d body=%q", response.Code, response.Body.String())
	}
}

func TestViewerMetadataPersistsOutsideBrowserStorage(t *testing.T) {
	directory := t.TempDir()
	registry := &Registry{path: filepath.Join(directory, stateFilename)}
	value := json.RawMessage(`[{"value":"epubcfi(/6/2)"}]`)

	if err := registry.WriteViewerMetadata("document", "reading-annotations:book", value); err != nil {
		t.Fatal(err)
	}

	reopened := &Registry{path: filepath.Join(directory, stateFilename)}
	stored, found, err := reopened.ReadViewerMetadata("document", "reading-annotations:book")
	if err != nil {
		t.Fatal(err)
	}
	if !found {
		t.Fatal("metadata was not persisted")
	}
	var got, want any
	if err := json.Unmarshal(stored, &got); err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(value, &want); err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("metadata=%s, want %s", stored, value)
	}
}

func TestViewerMetadataKeepsAnEmptyAnnotationList(t *testing.T) {
	registry := &Registry{path: filepath.Join(t.TempDir(), stateFilename)}
	value := json.RawMessage(`[]`)

	if err := registry.WriteViewerMetadata("document", "reading-annotations:book", value); err != nil {
		t.Fatal(err)
	}
	stored, found, err := registry.ReadViewerMetadata("document", "reading-annotations:book")
	if err != nil {
		t.Fatal(err)
	}
	if !found || string(stored) != "[]" {
		t.Fatalf("metadata=%s, found=%v", stored, found)
	}
}
