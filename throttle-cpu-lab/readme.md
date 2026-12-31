# CPU Throttling Lab (CFS) - Explanation and Scenario

## 1) What is CFS?

**CFS (Completely Fair Scheduler)** is the Linux CPU scheduler. It shares CPU time fairly across runnable processes.

In containers, CFS is also used to enforce CPU limits configured by Kubernetes.

---

## 2) What is CFS bandwidth control?

**CFS bandwidth control** limits how much CPU time a cgroup can use in each scheduling window.

- `cpu.cfs_period_us`: total window (commonly `100000us` = `100ms`)
- `cpu.cfs_quota_us`: allowed run time inside that window

For this lab:

- CPU limit = `200m` = `0.2 CPU`
- With `100ms` period, quota is about `20ms`

So the container can run for ~20ms and then must wait (throttle) for the rest of the period if it still wants CPU.

---

## 3) What is CPU throttling?

**CPU throttling** happens when a container reaches its CFS quota before the period ends. The kernel pauses further CPU execution for that cgroup until the next period.

Kubernetes exposes this through cgroup/cAdvisor metrics (for example throttled periods/time).

---

## 4) Impact of CPU throttling on applications

When a workload is CPU-bound, throttling usually causes:

- Higher request latency
- Lower throughput
- Tail-latency spikes (p95/p99)
- Slower background jobs
- Possible timeouts/retries in dependent systems

The app is not "crashed"; it is just forced to wait frequently.

---

## 5) Analysis of this lab

### Files and what they represent

- `server.js`: Node.js HTTP service with a CPU-heavy `/work` endpoint.
  - Each `/work` request runs a loop (`30,000,000` iterations + `Math.sqrt`) and returns processing time.
- `dockerfile`: builds the app image.
- `deployment.yaml`: deploys one replica with strict CPU/memory resources.

### Resource settings in the deployment

From `deployment.yaml`:

- `requests.cpu: 100m`
- `limits.cpu: 200m`

This means the pod is guaranteed a small baseline (`0.1 CPU`) but can burst only up to `0.2 CPU`. Under sustained CPU load from `/work`, CFS throttling is expected.

---

## 6) Throttling lab scenario (steps performed and expected outcome)

## Step A: Build image

```bash
docker build -t cpu-demo:v1 -f dockerfile .
```

## Step B: Deploy workload

```bash
kubectl apply -f deployment.yaml
kubectl get pods -l app=cpu-demo
```

## Step C: Generate CPU-bound traffic

Port-forward and call `/work` repeatedly.

```bash
kubectl port-forward deploy/cpu-demo 8080:8080
```

In another terminal:

```bash
for i in {1..20}; do curl -s http://localhost:8080/work; echo; done
```

## Step D: Observe throttling symptoms

- Request `processingTimeMs` increases during sustained load.
- Pod CPU usage approaches the limit.
- Throttle counters increase (environment-dependent metric source).

Typical checks:

```bash
kubectl top pod -l app=cpu-demo
kubectl describe pod -l app=cpu-demo
```

---

## 7) Scenario explanation

This lab intentionally combines:

1. A CPU-intensive handler (`/work`)
2. A low CPU limit (`200m`)

Result: each request competes for limited CPU quota. When quota is exhausted inside a CFS period, execution pauses until the next period. That repeated pause/resume pattern is exactly why response time stretches under load.

In short: **the application is healthy, but performance degrades because Linux CFS is correctly enforcing the Kubernetes CPU limit.**

