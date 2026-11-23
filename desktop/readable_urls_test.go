package main

import (
	"bytes"
	"compress/gzip"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"testing/fstest"
	"time"
)

func TestReadableDocumentAliases(t *testing.T) {
	r := &Registry{path: filepath.Join(t.TempDir(), "state.json"), state: persistentState{Version: stateVersion, Documents: map[string]Document{}}}
	name := "中文 #100%.pdf"
	first := Document{ID: "original-id", Path: filepath.Join("books", name), Alias: r.availableAliasLocked(name), ExpiresAt: time.Now().Add(time.Hour)}
	r.state.Documents[first.ID] = first
	if got := r.availableAliasLocked(name); got != "中文 #100%~2.pdf" {
		t.Fatalf("collision alias: %q", got)
	}
	if got, ok := r.DocumentByAlias(first.Alias); !ok || got.ID != first.ID {
		t.Fatalf("lookup %q: %+v", first.Alias, got)
	}
	if _, ok := r.DocumentByAlias(first.ID); ok {
		t.Fatal("internal ID resolved as an alias")
	}
	if err := r.writeLocked(); err != nil {
		t.Fatal(err)
	}
	content, err := os.ReadFile(r.path)
	if err != nil {
		t.Fatal(err)
	}
	var restored persistentState
	if err := json.Unmarshal(content, &restored); err != nil {
		t.Fatal(err)
	}
	if restored.Documents[first.ID].Alias != name {
		t.Fatal("alias not persisted")
	}
	first.ExpiresAt = time.Now().Add(-time.Hour)
	r.state.Documents[first.ID] = first
	if _, ok := r.DocumentByAlias(first.Alias); ok {
		t.Fatal("expired alias resolved")
	}
}

func TestReadableRouteLoadsViewer(t *testing.T) {
	var compressed bytes.Buffer
	writer := gzip.NewWriter(&compressed)
	writer.Write([]byte(`<html><script src="/assets/app.js"></script><link href="/logo.png"></html>`))
	writer.Close()
	handler := viewerAssetHandler{files: fstest.MapFS{"index.html.gz": &fstest.MapFile{Data: compressed.Bytes()}}}
	for _, tc := range []struct {
		method, acceptEncoding string
		compressed             bool
	}{
		{http.MethodGet, "gzip", true},
		{http.MethodGet, "*;q=1, gzip;q=0", false},
		{http.MethodHead, "gzip", true},
	} {
		method := tc.method
		request := httptest.NewRequest(method, "/read/"+url.PathEscape("中文 #100%.pdf"), nil)
		request.Header.Set("Accept-Encoding", tc.acceptEncoding)
		response := httptest.NewRecorder()
		handler.ServeHTTP(response, request)
		if response.Code != 200 {
			t.Fatalf("%s: %d", method, response.Code)
		}
		if !strings.HasPrefix(response.Header().Get("Content-Type"), "text/html") {
			t.Fatal("not HTML")
		}
		if got := response.Header().Get("Content-Encoding") == "gzip"; got != tc.compressed {
			t.Fatalf("%q: response gzip=%v", tc.acceptEncoding, got)
		}
		if method == http.MethodGet {
			var body io.Reader = response.Body
			if tc.compressed {
				reader, err := gzip.NewReader(body)
				if err != nil {
					t.Fatal(err)
				}
				defer reader.Close()
				body = reader
			}
			content, err := io.ReadAll(body)
			if err != nil || !strings.Contains(string(content), `src="/assets/app.js"`) {
				t.Fatal("embedded index missing root-relative assets", err)
			}
		}
		if method == http.MethodHead && response.Body.Len() != 0 {
			t.Fatal("HEAD returned body")
		}
	}
}
