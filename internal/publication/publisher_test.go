package publication

import (
	"context"
	"errors"
	"testing"
	"time"
)

type fakeTransport struct {
	endpoint     string
	connected    int
	disconnected int
	err          error
}

func (transport *fakeTransport) Connect(
	_ context.Context,
	port int,
) (string, error) {
	transport.connected = port
	return transport.endpoint, transport.err
}

func (transport *fakeTransport) Disconnect(
	_ context.Context,
	port int,
) error {
	transport.disconnected = port
	return transport.err
}

type sequenceRegistry struct {
	statuses []DeviceStatus
	err      error
}

func (registry *sequenceRegistry) Device(
	_ context.Context,
	serial string,
) (DeviceStatus, error) {
	if registry.err != nil {
		return DeviceStatus{}, registry.err
	}
	if len(registry.statuses) == 0 {
		return DeviceStatus{Serial: serial}, nil
	}
	status := registry.statuses[0]
	registry.statuses = registry.statuses[1:]
	return status, nil
}

func testPublisher(
	t *testing.T,
	transport ProviderTransport,
	registry Registry,
) *Publisher {
	t.Helper()
	publisher, err := NewPublisher(PublisherConfig{
		ConvergenceTimeout: time.Minute,
		PollInterval:       time.Second,
	}, transport, registry)
	if err != nil {
		t.Fatalf("NewPublisher() error = %v", err)
	}
	publisher.wait = func(context.Context, time.Duration) error { return nil }
	return publisher
}

func TestPublisherWaitsForReadyAndAbsentFacts(t *testing.T) {
	serial := "127.0.0.1:56000"
	transport := &fakeTransport{endpoint: serial}
	publisher := testPublisher(t, transport, &sequenceRegistry{
		statuses: []DeviceStatus{
			{Serial: serial, Present: true, Ready: false},
			{Serial: serial, Present: true, Ready: true},
		},
	})
	status, err := publisher.Publish(context.Background(), 56000, serial)
	if err != nil || !status.Ready || transport.connected != 56000 {
		t.Fatalf("Publish() = %#v, %v connected=%d", status, err, transport.connected)
	}

	publisher.registry = &sequenceRegistry{statuses: []DeviceStatus{
		{Serial: serial, Present: true, Ready: true},
		{Serial: serial, Present: false},
	}}
	status, err = publisher.Unpublish(context.Background(), 56000, serial)
	if err != nil || status.Present || transport.disconnected != 56000 {
		t.Fatalf(
			"Unpublish() = %#v, %v disconnected=%d",
			status,
			err,
			transport.disconnected,
		)
	}
}

func TestPublisherRejectsProviderSerialMismatch(t *testing.T) {
	publisher := testPublisher(
		t,
		&fakeTransport{endpoint: "127.0.0.1:56001"},
		&sequenceRegistry{},
	)
	if _, err := publisher.Publish(
		context.Background(),
		56000,
		"127.0.0.1:56000",
	); !errors.Is(err, ErrInvalidConfig) {
		t.Fatalf("Publish() error = %v", err)
	}
}

func TestPublisherReportsNotConvergedWhenNeverReady(t *testing.T) {
	serial := "127.0.0.1:56000"
	publisher, err := NewPublisher(PublisherConfig{
		ConvergenceTimeout: 30 * time.Millisecond,
		PollInterval:       time.Millisecond,
	}, &fakeTransport{endpoint: serial}, &sequenceRegistry{})
	if err != nil {
		t.Fatalf("NewPublisher() error = %v", err)
	}
	status, err := publisher.Publish(context.Background(), 56000, serial)
	if !errors.Is(err, ErrNotConverged) {
		t.Fatalf("Publish() error = %v, want ErrNotConverged", err)
	}
	if status.Present || status.Ready {
		t.Fatalf("Publish() status = %#v, want the last absent status", status)
	}
}

func TestNewPublisherRejectsPollIntervalNotBelowTimeout(t *testing.T) {
	_, err := NewPublisher(PublisherConfig{
		ConvergenceTimeout: time.Second,
		PollInterval:       time.Second,
	}, &fakeTransport{}, &sequenceRegistry{})
	if !errors.Is(err, ErrInvalidConfig) {
		t.Fatalf("NewPublisher() error = %v, want ErrInvalidConfig", err)
	}
}
