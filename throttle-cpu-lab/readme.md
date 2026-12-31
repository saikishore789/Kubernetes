# Kubernetes CPU Throttling Lab – CFS Bandwidth Control

## 1. Lab Objective

Understand how Linux CPU scheduling and CFS bandwidth control work, how Kubernetes CPU limits cause CPU throttling, and how CPU throttling impacts application performance.

In this lab, we deploy a CPU-intensive application in Kubernetes using `kind`, generate traffic using Fortio, observe CPU throttling, increase the CPU limit, and compare application performance.

## 2. What is CFS?

**CFS (Completely Fair Scheduler)** is the traditional Linux scheduler for normal processes.

Its purpose is to distribute CPU processing time fairly among runnable processes based on their scheduling weights and priorities.

For example, if multiple processes need CPU resources, Linux schedules them so that they share available CPU time fairly.

CFS is also the historical name associated with Linux CPU bandwidth control. Modern Linux kernels have evolved their normal scheduling implementation, but Kubernetes CPU quota controls are still commonly referred to as CFS bandwidth control.

## 3. What is CFS Bandwidth Control?

CFS bandwidth control limits how much CPU time a process or container can consume within a configured time period.

Kubernetes implements CPU limits using Linux cgroups.

Two important settings are:

- **CPU quota:** Maximum CPU time available.
- **CPU period:** Time window during which that quota is available.

### Example: 200m CPU limit

Our application initially has a CPU limit of `200m`.

- CPU period = 100ms
- CPU quota = 20ms
- Available CPU time = 20ms per 100ms period

This means the container can consume 20 milliseconds of CPU time during each 100-millisecond period.

If the application consumes its allocated CPU quota before the period ends, Linux temporarily prevents it from running until the next period.

This is called CPU throttling.

## 4. What is CPU Throttling?

CPU throttling happens when a container reaches its configured CPU quota.

Linux temporarily pauses the container's CPU execution until more CPU quota becomes available.

Example:

1. Container receives 20ms of CPU time.
2. Application consumes the entire 20ms.
3. CPU quota is exhausted.
4. Container is throttled for the remaining period.
5. The next period starts and CPU execution resumes.

**Important:** CPU throttling is not a container crash. The application continues running, but its CPU execution is restricted.

## 5. How CPU Throttling Impacts an Application

Consider a production application receiving API requests.

When CPU throttling occurs:

- Application threads get less CPU execution time.
- Requests may wait longer in application queues.
- API response time increases.
- p95 and p99 latency can increase.
- Request timeouts may occur.
- Throughput may decrease.
- User experience can become slower.

For example:

A payment API normally responds in 100ms. Due to CPU throttling, requests may take 500ms or longer.

If requests exceed client or gateway timeout limits, users may experience failed transactions even though the application pod is still Running.

**SRE perspective:** CPU throttling is an infrastructure-level signal. We should investigate whether it is causing user-facing latency, errors, or SLO degradation before treating it as a production incident.

## 6. Lab Architecture

```text
                  Fortio Load Generator
                   (20 concurrent users)
                           |
                           |
                           v
                    Kubernetes Service
                       cpu-demo
                           |
                           v
                    CPU Demo Application
                       (Node.js)
                           |
                           v
                    Linux cgroups v2
                           |
                           v
                    CPU Quota Control
                           |
                 CPU throttling at 200m
```

Environment:

- Kubernetes: kind
- Application: Node.js CPU-intensive HTTP endpoint
- Load generator: Fortio
- Initial CPU limit: 200m
- Updated CPU limit: 1000m
- CPU monitoring: Linux cgroup v2 statistics

## 7. Lab Implementation – Step by Step

### Step 1: Create kind cluster

```bash
kind create cluster --name cpu-lab
kubectl get nodes
```

This creates a local Kubernetes cluster for testing.

### Step 2: Deploy CPU-intensive application

The Node.js application exposes a `/work` endpoint that performs CPU-intensive calculations.

Example Deployment configuration:

```yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: cpu-demo
spec:
  replicas: 1
  selector:
    matchLabels:
      app: cpu-demo
  template:
    metadata:
      labels:
        app: cpu-demo
    spec:
      containers:
        - name: cpu-demo
          image: cpu-demo:latest
          imagePullPolicy: IfNotPresent
          ports:
            - containerPort: 8080
          resources:
            requests:
              cpu: 100m
            limits:
              cpu: 200m
```

For a local kind cluster, build the image and load it into the cluster:

```bash
docker build -t cpu-demo:latest .
kind load docker-image cpu-demo:latest --name cpu-lab
kubectl apply -f deployment.yaml
```

### Step 3: Expose application using Service

```bash
kubectl expose deployment cpu-demo \
  --name=cpu-demo \
  --port=8080 \
  --target-port=8080
```

Verify:

```bash
kubectl get pods
kubectl get svc
```

The Service provides a stable DNS name for the application.

### Step 4: Create Fortio load-generator pod

Initially, we tried to run `sleep 3600` inside the Fortio container.

However, the pod failed with:

```text
exec: "sleep": executable file not found in $PATH
```

The reason was that the Fortio image did not contain the `sleep` executable in its PATH.

We resolved this by running the Fortio server directly:

```bash
kubectl delete pod load-generator --ignore-not-found

kubectl run load-generator \
  --image=fortio/fortio \
  --restart=Never \
  --command -- /usr/bin/fortio server
```

Verify:

```bash
kubectl get pod load-generator
```

Wait until the pod status becomes `Running`.

### Step 5: Generate application traffic

Execute the Fortio load test:

```bash
kubectl exec load-generator -- \
  /usr/bin/fortio load \
  -c 20 \
  -qps 0 \
  -t 60s \
  http://cpu-demo:8080/work
```

Command explanation:

| Parameter | Explanation |
|---|---|
| `-c 20` | 20 concurrent workers |
| `-qps 0` | No fixed requests-per-second limit |
| `-t 60s` | Run test for 60 seconds |
| `/work` | CPU-intensive application endpoint |

Fortio sends concurrent requests to the application, creating CPU demand.

### Step 6: Inspect CPU quota

Find the application pod:

```bash
POD=$(kubectl get pod -l app=cpu-demo \
  -o jsonpath='{.items[0].metadata.name}')
```

Check the CPU quota:

```bash
kubectl exec "$POD" -- cat /sys/fs/cgroup/cpu.max
```

Expected output for a 200m limit:

```text
20000 100000
```

Interpretation:

- `20000` = 20,000 microseconds of CPU quota.
- `100000` = 100,000 microseconds CPU period.
- This equals 20ms of CPU time per 100ms period.

### Step 7: Inspect CPU throttling statistics

```bash
kubectl exec "$POD" -- cat /sys/fs/cgroup/cpu.stat
```

Important fields:

| Field | Meaning |
|---|---|
| `nr_periods` | Number of CPU bandwidth periods |
| `nr_throttled` | Number of periods in which throttling occurred |
| `throttled_usec` | Cumulative throttled time in microseconds |

Run this command before and after the Fortio test and compare the counter changes.

If `nr_throttled` and `throttled_usec` increase during the load test, the container is experiencing CPU throttling.

These are cumulative counters, so compare differences rather than looking only at the final values.

### Step 8: Increase CPU limit

Initially, the application has a CPU limit of 200m.

Increase it to 1000m:

```bash
kubectl set resources deployment cpu-demo \
  --containers=cpu-demo \
  --limits=cpu=1000m
```

Check rollout:

```bash
kubectl rollout status deployment/cpu-demo
```

Get the new application pod:

```bash
POD=$(kubectl get pod -l app=cpu-demo \
  -o jsonpath='{.items[0].metadata.name}')
```

Check CPU quota again:

```bash
kubectl exec "$POD" -- cat /sys/fs/cgroup/cpu.max
```

Expected output:

```text
100000 100000
```

Interpretation:

- CPU quota = 100ms
- CPU period = 100ms
- CPU limit = 1 full CPU core

### Step 9: Run Fortio test again

```bash
kubectl exec load-generator -- \
  /usr/bin/fortio load \
  -c 20 \
  -qps 0 \
  -t 60s \
  http://cpu-demo:8080/work
```

Compare the results with the first test.

Observe:
- Average response time
- p95 latency
- p99 latency
- Requests per second
- HTTP errors
- CPU throttling counter changes

## 8. Expected Before-and-After Comparison

| Metric | Before | After |
|---|---|---|
| CPU limit | 200m | 1000m |
| CPU quota | 20ms | 100ms |
| CPU period | 100ms | 100ms |
| CPU throttling | Measure | Measure |
| Average latency | Measure | Measure |
| p99 latency | Measure | Measure |
| Throughput | Measure | Measure |

The expected outcome is reduced CPU throttling and improved application response time after increasing the CPU limit, provided CPU quota was the actual bottleneck and the node has enough available CPU.

Actual results depend on the host machine, application workload, and concurrent resource usage.

## 9. Real-Time Production Scenario

Imagine a production Kubernetes application running a payment API.

The application has a CPU limit of 200m.

During normal traffic, the application performs well. During a sudden increase in traffic:

1. More API requests arrive.
2. Application threads consume CPU faster.
3. The container reaches its CPU quota.
4. Linux throttles the container.
5. API requests wait longer for CPU execution.
6. p95 and p99 latency increase.
7. Some requests may exceed gateway timeout limits.
8. Users experience slow or failed payments.

As an SRE, I would investigate:

- Application latency and error rate.
- CPU usage versus CPU limit.
- CPU throttling counters.
- Pod restarts and OOM events.
- Downstream database or service latency.
- Node-level CPU availability.

If CPU throttling is confirmed as the bottleneck, I would evaluate increasing the CPU limit, optimizing application code, or scaling the workload horizontally.

I would then validate whether user-facing latency and error rates improved.

## 10. Important SRE Takeaway

**High CPU usage does not always mean an application is unhealthy.**

Similarly, CPU throttling does not automatically mean users are impacted.

Correlate infrastructure metrics with application metrics:

- CPU usage
- CPU throttling
- Request rate
- Error rate
- p95 and p99 latency
- SLO and error-budget burn rate

The goal is not simply to reduce CPU throttling. The goal is to maintain application reliability and user experience.

## 11. Cleanup

```bash
kubectl delete deployment cpu-demo
kubectl delete svc cpu-demo
kubectl delete pod load-generator
kind delete cluster --name cpu-lab
```

**Lab conclusion:** This experiment demonstrates how Kubernetes CPU limits are enforced through Linux cgroup CPU bandwidth control, how quota exhaustion causes CPU throttling, and how increasing available CPU quota can improve application performance when CPU throttling is the actual bottleneck.