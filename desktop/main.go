package main

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/signal"
	"syscall"
	"time"
)

func main() {
	args := os.Args[1:]
	if err := run(args); err != nil {
		if len(args) == 1 && args[0] == "daemon" {
			_ = RecordDaemonError(err)
			os.Exit(1)
		}
		ReportError("epub.ts", err.Error())
		os.Exit(1)
	}
}

func run(args []string) error {
	if len(args) == 0 {
		return openViewer("")
	}
	switch args[0] {
	case "launch-from-installer":
		if len(args) != 1 {
			return usageError()
		}
		return launchFromInstaller()
	case "start":
		if len(args) != 1 {
			return usageError()
		}
		return startDaemon()
	case "daemon":
		if len(args) != 1 {
			return usageError()
		}
		return runDaemon()
	case "stop":
		if len(args) != 1 {
			return usageError()
		}
		return StopDaemon()
	case "status":
		if len(args) != 1 {
			return usageError()
		}
		return printStatus()
	case "open":
		if len(args) > 2 {
			return usageError()
		}
		if len(args) == 1 {
			return openViewer("")
		}
		return openViewer(args[1])
	case "purge":
		if len(args) != 1 {
			return usageError()
		}
		return Purge()
	default:
		return usageError()
	}
}

func printStatus() error {
	if err := prepareStatusOutput(); err != nil {
		return err
	}
	running, err := DaemonRunning()
	if err != nil {
		return err
	}
	if running {
		_, err := fmt.Fprintln(os.Stdout, "running")
		return err
	}
	if _, err := fmt.Fprintln(os.Stdout, "stopped"); err != nil {
		return err
	}
	failure, err := LastDaemonError()
	if err != nil {
		return err
	}
	if failure != nil {
		_, err := fmt.Fprintf(os.Stdout, "last error: %s\nfailed at: %s\n", failure.Error, failure.FailedAt.Format(time.RFC3339))
		return err
	}
	return nil
}

func usageError() error {
	return errors.New("usage: epub.ts <start|daemon|status|stop|open [document]|purge>")
}

func openViewer(argument string) error {
	var documentPath string
	var err error
	if argument != "" {
		documentPath, err = ResolveTarget(argument)
		if err != nil {
			return err
		}
	}

	if err := startDaemon(); err != nil {
		return err
	}
	var viewerURL string
	if documentPath == "" {
		viewerURL, err = WelcomeURL()
	} else {
		viewerURL, err = RegisterWithDaemon(documentPath)
	}
	if err != nil {
		return err
	}
	if err := OpenBrowser(viewerURL); err != nil {
		return fmt.Errorf("open browser: %w", err)
	}
	return nil
}

func startDaemon() error {
	running, runningBuild, err := daemonStatus()
	if err != nil {
		return err
	}
	if running && runningBuild == buildID {
		return nil
	}
	if running {
		if err := StopDaemon(); err != nil {
			return fmt.Errorf("replace older epub.ts daemon: %w", err)
		}
	}

	executable, err := os.Executable()
	if err != nil {
		return fmt.Errorf("locate epub.ts executable: %w", err)
	}
	if err := StartBackgroundProcess(executable, "daemon"); err != nil {
		return fmt.Errorf("start epub.ts daemon: %w", err)
	}

	deadline := time.Now().Add(10 * time.Second)
	var lastError error
	for time.Now().Before(deadline) {
		time.Sleep(50 * time.Millisecond)
		running, runningBuild, err = daemonStatus()
		if err != nil {
			lastError = err
			continue
		}
		if running && runningBuild == buildID {
			return nil
		}
	}
	if lastError != nil {
		return fmt.Errorf("epub.ts daemon did not become ready: %w", lastError)
	}
	return errors.New("epub.ts daemon did not become ready within 10 seconds")
}

func runDaemon() error {
	app, err := NewApp()
	if err != nil {
		return err
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	_, err = app.Start(ctx)
	if err != nil {
		return err
	}
	_ = ClearDaemonError()
	return app.Wait()
}
