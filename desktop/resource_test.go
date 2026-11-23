package main

import (
	"mime"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestServeRefreshesVersionAfterExternalChange(t *testing.T) {
	path := filepath.Join(t.TempDir(), "document.epub")
	if err := os.WriteFile(path, []byte("version one"), 0o600); err != nil {
		t.Fatal(err)
	}
	resource, err := NewResource(path)
	if err != nil {
		t.Fatal(err)
	}
	first := httptest.NewRecorder()
	if err := resource.Serve(first, httptest.NewRequest(http.MethodHead, "/resource", nil)); err != nil {
		t.Fatal(err)
	}
	firstVersion := first.Header().Get("ETag")

	if err := os.WriteFile(path, []byte("a different version"), 0o600); err != nil {
		t.Fatal(err)
	}
	// Some file systems have coarse timestamp resolution. Force a distinct
	// timestamp as well as a distinct size so the metadata cache is invalidated.
	changed := time.Now().Add(2 * time.Second)
	if err := os.Chtimes(path, changed, changed); err != nil {
		t.Fatal(err)
	}
	second := httptest.NewRecorder()
	if err := resource.Serve(second, httptest.NewRequest(http.MethodHead, "/resource", nil)); err != nil {
		t.Fatal(err)
	}
	secondVersion := second.Header().Get("ETag")
	if secondVersion == "" || secondVersion == firstVersion {
		t.Fatalf("ETag did not refresh after external change: %q", secondVersion)
	}
}

func TestServeReportsDocumentFilename(t *testing.T) {
	for _, filename := range []string{"reader.epub", "reader copy.epub", "中文 书.epub"} {
		t.Run(filename, func(t *testing.T) {
			path := filepath.Join(t.TempDir(), filename)
			if err := os.WriteFile(path, []byte("epub"), 0o600); err != nil {
				t.Fatal(err)
			}
			resource, err := NewResource(path)
			if err != nil {
				t.Fatal(err)
			}
			response := httptest.NewRecorder()
			if err := resource.Serve(response, httptest.NewRequest(http.MethodHead, "/resource", nil)); err != nil {
				t.Fatal(err)
			}
			disposition := response.Header().Get("Content-Disposition")
			kind, params, err := mime.ParseMediaType(disposition)
			if err != nil || kind != "inline" || params["filename"] != filename {
				t.Fatalf("unexpected Content-Disposition: %q", disposition)
			}
		})
	}
}
