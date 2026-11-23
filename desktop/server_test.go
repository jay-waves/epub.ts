package main

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestDocumentRoutesExposeOnlyEpubOperations(t *testing.T) {
	path := filepath.Join(t.TempDir(), "book.epub")
	if err := os.WriteFile(path, []byte("epub"), 0o600); err != nil {
		t.Fatal(err)
	}
	document := Document{ID: "document", Alias: "book.epub", Path: path, ExpiresAt: time.Now().Add(time.Hour)}
	app := &App{
		registry:  &Registry{state: persistentState{Documents: map[string]Document{document.ID: document}}},
		resources: make(map[string]*Resource),
	}

	assertDocumentStatus(t, app, http.MethodHead, "/api/documents/document", http.StatusNotFound)
	assertDocumentStatus(t, app, http.MethodHead, "/api/documents/book.epub", http.StatusOK)
	assertDocumentStatus(t, app, http.MethodPut, "/api/documents/book.epub", http.StatusMethodNotAllowed)
	assertDocumentStatus(t, app, http.MethodPost, "/api/documents/book.epub/copy", http.StatusNotFound)
	assertDocumentStatus(t, app, http.MethodPost, "/api/documents/book.epub/annotations", http.StatusMethodNotAllowed)
}

func TestStatusReportsDaemonBuild(t *testing.T) {
	response := httptest.NewRecorder()
	(&App{}).handleStatus(response, httptest.NewRequest(http.MethodGet, "/api/control/status", nil))
	if response.Code != http.StatusNoContent {
		t.Fatalf("status=%d, want %d", response.Code, http.StatusNoContent)
	}
	if got := response.Header().Get("X-EPUB-TS-Build"); got != buildID {
		t.Fatalf("build=%q, want %q", got, buildID)
	}
}

func TestSecurityHeadersIncludeContentSecurityPolicy(t *testing.T) {
	response := httptest.NewRecorder()
	handler := (&App{}).securityHeaders(http.HandlerFunc(func(response http.ResponseWriter, _ *http.Request) {
		response.WriteHeader(http.StatusNoContent)
	}))

	handler.ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/", nil))

	if got := response.Header().Get("Content-Security-Policy"); got != contentSecurityPolicy {
		t.Fatalf("Content-Security-Policy=%q, want %q", got, contentSecurityPolicy)
	}
}

func assertDocumentStatus(t *testing.T, app *App, method, target string, expected int) {
	t.Helper()
	response := httptest.NewRecorder()
	app.handleDocument(response, httptest.NewRequest(method, target, nil))
	if response.Code != expected {
		t.Fatalf("%s %s: status=%d, want %d", method, target, response.Code, expected)
	}
}
