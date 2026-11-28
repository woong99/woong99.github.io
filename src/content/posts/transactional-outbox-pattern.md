---
title: 'Transactional Outbox 패턴, 직접 재현하고 세 가지 방식 비교해 보기'
description: '커밋은 됐는데 이벤트가 사라지는 Dual Write 문제를 재현하고, Polling Publisher, 즉시 발행 + 폴링 백업, CDC(Debezium)를 같은 장애와 같은 부하에서 비교했다.'
pubDate: 2026-11-28
tags: ['kafka', 'outbox', 'spring', 'cdc']
---
## 개요

```kotlin
@Transactional
fun create(productId: Long, quantity: Int): Order {
    // 1. 주문 저장 (DB)
    val order = orderRepository.save(Order(productId = productId, quantity = quantity))

    // 2. 다음 프로세스(배송/출고)를 위한 이벤트 발행 (Kafka)
    val event = OrderCreatedEvent(order.id, order.productId, order.quantity, order.createdAt)
    kafkaTemplate.send(ORDER_CREATED_TOPIC, order.id.toString(), jsonMapper.writeValueAsString(event))

    return order
}
```

위 예제는 간단한 주문 데이터 저장 후 다음 프로세스를 위해 Kafka 이벤트를 발행하는 예시이다.

겉보기에는 아무 문제가 없어 보이지만, 상황에 따라서는 데이터 유실이 발생할 수 있다.

`@Transactional`이 붙어 있으니 주문 저장과 이벤트 발행이 하나로 묶여 있을 것 같지만, 실제로 이 어노테이션이 관리하는 건 DB 트랜잭션뿐이다. Kafka 발행은 그 바깥에서 따로 일어난다. 게다가 `kafkaTemplate.send()`는 비동기라서, 메시지를 프로듀서 내부 버퍼에 넣기만 하고 바로 반환된다. 발행이 실패하더라도 이 코드는 그 사실을 모른다.

이렇게 하나의 작업에서 서로 다른 두 시스템(DB, 메시지 브로커)에 따로 쓰는 것을 **Dual Write 문제**라고 부른다. 두 쓰기를 원자적으로 묶을 방법이 없으니 둘 중 하나만 성공하는 상황이 생길 수 있고, 이걸 해결하는 대표적인 방법이 **Transactional Outbox 패턴**이다.

이번 글에서는 먼저 위 코드에서 실제로 이벤트가 유실되는 상황을 재현해 보고, Outbox 패턴을 구현하는 대표적인 방식 세 가지를 같은 장애, 같은 부하 조건에서 비교해 봤다.

## 문제 재현: 커밋은 됐는데 이벤트가 사라진다

위 코드에서 일어날 수 있는 문제는 여러 가지가 있지만, 가장 치명적인 건 **DB 커밋은 성공했는데 Kafka 발행은 실패하는 경우**다. 주문은 존재하는데 배송 서비스는 그 주문이 생긴 줄도 모르게 된다.

재현 순서는 이렇다.

1. 정상 상태에서 주문을 하나 생성해서 DB와 Kafka 양쪽에 다 들어가는 걸 확인한다.
2. Kafka 컨테이너를 네트워크에서 분리한다 (`docker network disconnect`).
3. 주문을 생성한다.
4. 2분 정도 기다렸다가 네트워크를 복구하고 토픽을 확인한다.

결과는 다음과 같았다.

| orderId | 상황 | API 응답 | DB | Kafka |
|---|---|---|---|---|
| 15 | 정상 | 201 | O | O |
| 16 | 네트워크 분리 | 201 (0.005초) | O | X |

API는 0.005초 만에 201을 응답했고 DB에도 주문이 커밋됐다. 그리고 정확히 120초 뒤에 애플리케이션 로그에 이런 에러가 찍혔다.

```
ERROR ... LoggingProducerListener : Exception thrown when sending a message with key='16' ...
org.apache.kafka.common.errors.TimeoutException: Expiring 1 record(s) for order.created-0:120001 ms has passed since batch creation.
```

120초는 프로듀서의 `delivery.timeout.ms` 기본값이다. 프로듀서가 버퍼에 들고 재시도하다가 시간이 다 되자 메시지를 버린 것이다. 이 시점에는 응답도 커밋도 이미 끝났기 때문에 되돌릴 방법이 없고, 네트워크를 복구한 뒤 토픽을 처음부터 읽어 봐도 16번 주문의 이벤트는 없었다.

유실만 문제가 아니다. 프로듀서가 브로커와의 연결이 끊긴 걸 먼저 알아차린 상태라면, `send()`는 메타데이터를 기다리느라 `max.block.ms`(기본 60초) 동안 블로킹된다. 이건 트랜잭션과 DB 커넥션을 잡은 채로 기다리는 거라, 요청이 몰리면 커넥션 풀이 바닥나서 Kafka와 상관없는 API까지 같이 멈출 수 있다.

## Transactional Outbox 패턴

해결 방법의 핵심은 간단하다. 두 시스템에 따로 쓰지 말고, **DB 한 곳에만 쓰자**는 것이다.

이벤트를 Kafka로 바로 보내는 대신, 주문과 같은 트랜잭션에서 outbox라는 테이블에 "보내야 할 이벤트"를 함께 저장한다. 그러면 주문과 이벤트 기록은 같이 커밋되거나 같이 롤백된다. 주문만 있고 이벤트 기록은 없는 상태가 원천적으로 생기지 않는다.

```kotlin
@Transactional
fun create(productId: Long, quantity: Int): Order {
    val order = orderRepository.save(Order(productId = productId, quantity = quantity))

    val event = OrderCreatedEvent(order.id, order.productId, order.quantity, order.createdAt)
    outboxEventRepository.save(
        OutboxEvent(
            aggregateType = "ORDER",
            aggregateId = order.id.toString(),
            topic = ORDER_CREATED_TOPIC,
            payload = jsonMapper.writeValueAsString(event),
        ),
    )

    return order
}
```

그럼 outbox에 쌓인 이벤트는 누가 Kafka로 보내느냐. 이걸 Message Relay라고 하고, 이걸 어떻게 구현하느냐에 따라 방식이 나뉜다. 아래부터 세 가지를 차례로 살펴본다.

## 방법 1. Polling Publisher

가장 기본적인 방식이다. 스케줄러가 주기적으로 outbox 테이블에서 아직 발행되지 않은(PENDING) 이벤트를 조회해서 Kafka로 보내고, 성공하면 PUBLISHED로 바꾼다.

```kotlin
@Scheduled(fixedDelay = 1000)
fun relay() {
    val events = outboxEventRepository.findTop100ByStatusOrderByIdAsc(OutboxStatus.PENDING)

    for (event in events) {
        try {
            kafkaTemplate.send(event.topic, event.aggregateId, event.payload).get()
        } catch (e: Exception) {
            log.warn("outbox relay failed, retry next tick: outboxId={}", event.id)
            return
        }
        event.markPublished()
        outboxEventRepository.save(event)
    }
}
```

포인트는 두 가지다.

- `send().get()`으로 브로커 응답(ack)까지 확인한 뒤에만 PUBLISHED로 바꾼다. 처음 예제처럼 결과를 버리지 않는다.
- 실패하면 그 자리에서 멈추고 다음 주기에 같은 이벤트부터 다시 시도한다. 그래야 뒤의 이벤트가 앞의 이벤트를 추월하지 않는다.

참고로 이 릴레이에서는 프로듀서의 `delivery.timeout.ms`를 기본값 120초에서 10초로 줄였다. 기본값 그대로면 장애 시 이벤트 하나에 최대 2분씩 묶이고, 그 사이 버퍼에 남은 메시지가 늦게 전달되면서 재시도한 메시지와 중복될 수 있기 때문이다.

### 같은 장애에서는 복구된다

앞에서와 똑같이 Kafka 네트워크를 분리하고 주문을 생성해 봤다.

| 시각 | 상황 | outbox 상태 | Kafka |
|---|---|---|---|
| 17:34:07 | 네트워크 분리 후 주문 생성 (201) | PENDING | X |
| ~17:34:27 | 20초 동안 릴레이 3번 실패 | PENDING | X |
| 17:34:35 | 네트워크 복구 후 다음 주기 | PUBLISHED | O (1건) |

앞에서는 사라졌던 이벤트가, 이번에는 DB에 PENDING으로 남아 있다가 네트워크가 돌아오자 정상적으로 발행됐다. 커밋 직후 앱이 죽는 경우도 마찬가지다. 보낼 목록이 메모리가 아니라 DB에 있으니 재시작하면 이어서 보낸다.

대신 "바로" 발행되지는 않는다. 정상 상황에서도 폴링 주기(1초)만큼 늦어질 수 있고, 장애 중에는 복구될 때까지 밀린다. 그동안은 DB에는 주문이 있는데 Kafka에는 이벤트가 아직 없는, 둘이 잠깐 어긋난 상태가 된다. 그래도 결국에는 발행되면서 둘이 맞춰지는데, 이렇게 당장은 아니어도 결국 일치하는 것을 최종적 일관성(eventual consistency)이라고 한다.

### 트래픽이 많으면 계속 밀린다

이 방식의 가장 큰 단점은 처리량이다. 초당 200건씩 60초 동안 주문을 넣어 봤다.

| 경과 | 생성 | 발행 | PENDING | 발행 지연 |
|---|---|---|---|---|
| 10초 | 2,001 | 538 | 1,463 | 7.3초 |
| 30초 | 6,050 | 1,766 | 4,284 | 21.4초 |
| 60초 (부하 종료) | 12,000 | 3,637 | 8,363 | 42.4초 |
| 120초 | 12,000 | 7,260 | 4,740 | 85.0초 |
| 197초 | 12,000 | 11,864 | 136 | 137.9초 |

릴레이는 부하와 상관없이 초당 60건 정도에서 꽉 막혔다. 초당 200건이 들어오는데 60건씩만 빠지니 PENDING이 계속 쌓였고, 마지막 이벤트는 주문하고 138초가 지나서야 발행됐다. 부하가 끝난 뒤에도 다 비우는 데 142초가 걸렸다.

재미있는 건 그 와중에 API는 멀쩡했다는 점이다. 12,000건 전부 201이었고 p99가 2.8ms였다. API 응답 시간만 보고 있으면 이벤트가 2분 넘게 밀리고 있다는 걸 전혀 알 수 없다. outbox를 쓴다면 PENDING 개수나 가장 오래된 PENDING의 나이 같은 지표를 따로 봐야 한다.

초당 60건에서 막히는 이유는 계산해 보면 바로 나온다. 한 번에 100건을 처리하는 데 0.6초 정도 걸리고, 끝나면 1초를 쉰다. 100건 / 1.6초면 초당 62건 정도다. 건마다 Kafka 응답을 기다리고(`get()`), UPDATE도 한 건씩 날리니 느릴 수밖에 없다. 배치를 비동기로 보내거나, 밀려 있으면 쉬지 않고 계속 처리하는 식으로 개선할 여지는 있다.

그 밖에도 이런 단점이 있다.

- 릴레이를 여러 인스턴스에서 돌리면 같은 PENDING 행을 동시에 읽어서 중복 발행된다. `SELECT ... FOR UPDATE SKIP LOCKED`나 분산 락이 필요하다.
- 순서를 지키려고 실패하면 멈추는 구조라서, 계속 실패하는 이벤트가 하나 있으면 뒤가 전부 막힌다.
- 발행된 행이 계속 쌓이니 주기적으로 지워 줘야 한다.
- 이벤트가 없어도 계속 조회 쿼리가 나간다. 폴링 주기를 줄이면 지연은 줄지만 DB 부하는 늘어난다.

## 방법 2. 커밋 직후 즉시 발행 + 폴링 백업

Polling Publisher의 지연과 처리량 문제를 해결하려고 많이 쓰는 방식이다. outbox에 저장하는 건 똑같고, 발행 경로를 둘로 나눈다.

- 평소에는 트랜잭션이 커밋되자마자 바로 보낸다.
- 바로 보내다가 실패한 것만 스케줄러가 주워서 보낸다.

커밋 직후에 실행되는 건 Spring의 `@TransactionalEventListener(phase = AFTER_COMMIT)`을 사용했다.

```kotlin
// 서비스: outbox 저장 후 스프링 이벤트 발행
val outbox = outboxEventV3Repository.save(OutboxEventV3(...))
eventPublisher.publishEvent(OutboxV3SavedEvent(outbox.id, outbox.topic, outbox.aggregateId, outbox.payload))
```

```kotlin
// 커밋된 경우에만 실행
@TransactionalEventListener(phase = TransactionPhase.AFTER_COMMIT)
fun onCommitted(event: OutboxV3SavedEvent) {
    try {
        executor.execute { publish(event) }
    } catch (e: RejectedExecutionException) {
        log.warn("queue full, leave to fallback: outboxId={}", event.outboxId)
    }
}

private fun publish(event: OutboxV3SavedEvent) {
    try {
        kafkaSender.sendAndWait(event.topic, event.key, event.payload)
    } catch (e: Exception) {
        log.warn("immediate publish failed, leave to fallback: outboxId={}", event.outboxId)
        return
    }
    outboxEventV3Repository.markPublished(event.outboxId, PublishedBy.IMMEDIATE)
}
```

구현하면서 신경 쓴 부분은 이렇다.

- `AFTER_COMMIT`은 기본적으로 요청 스레드에서 동기로 실행된다. 여기서 그냥 보내면 Kafka 장애가 다시 API 응답 지연으로 번지기 때문에, 별도 스레드풀(8개)로 넘겨서 비동기로 보냈다.
- 리스너에서 예외를 던지면 안 된다. 이미 커밋이 끝난 뒤라서, 예외가 나면 저장은 됐는데 응답만 500이 되는 이상한 상황이 된다. 실패는 로그만 남기고 백업 스케줄러에 맡긴다.
- 백업 스케줄러는 생성된 지 5초가 지난 PENDING만 가져간다. 즉시 발행이 아직 처리 중인 행을 스케줄러가 동시에 집어서 중복으로 보내는 걸 줄이기 위해서다.

### 결과

장애 상황에서는 즉시 발행이 실패하고 PENDING으로 남았다가, 네트워크가 복구되자 백업 스케줄러가 발행했다. 정상 상황에서는 생성부터 발행까지 8.5ms였다. 폴링을 기다리지 않으니 당연히 빠르다.

같은 부하(초당 200건, 60초)를 넣었을 때 차이가 확실했다.

| | Polling Publisher | 즉시 발행 + 폴링 백업 |
|---|---|---|
| PENDING 최대 | 8,363 | 2 |
| 최대 발행 지연 | 137.9초 | 13.1ms |
| 부하 종료 후 소진 시간 | 142초 | 0초 |
| API p99 | 2.8ms | 3.42ms |

12,000건 전부 즉시 발행으로 나갔고, 백업 스케줄러가 처리한 건 0건이었다. 평상시에는 즉시 발행이 거의 다 처리하고, 폴링은 정말 안전망 역할만 한다.

### 대신 순서를 잃는다

이 방식은 발행 순서가 보장되지 않는다. 처음에는 "요청이 동시에 들어오면 먼저 들어온 게 늦게 커밋될 수 있어서" 그런가 싶었는데, 따져 보면 그건 이유가 아니었다.

서로 다른 주문 A와 B 사이에는 원래 지켜야 할 순서가 없다. 순서가 중요한 건 같은 주문의 생성 → 취소처럼 같은 대상에 대한 이벤트들인데, 이건 DB가 순서를 정해 준다. 취소는 주문이 커밋돼 있어야 처리할 수 있으니까. 그래서 커밋 순서 자체는 분명하다.

문제는 커밋 이후, 발행 단계다.

```
커밋 순서:   [생성] 커밋 ──→ [취소] 커밋
                 ↓               ↓
스레드풀:     thread-3        thread-5
                 ↓ (잠깐 지연)
Kafka 도착:   [취소] ──→ [생성]
```

여러 스레드가 각자 `send()`를 호출하니, 먼저 커밋된 이벤트의 스레드가 조금만 늦어도 순서가 뒤집힌다. 더 심한 건 생성 이벤트의 즉시 발행이 실패한 경우다. 생성은 최소 5초 뒤에 백업 스케줄러로 나가는데, 그 사이 취소는 즉시 발행으로 먼저 나가 버린다. 컨슈머 입장에서는 생기지도 않은 주문의 취소를 받게 된다.

결국 처리량을 얻으려고 한 줄로 보내던 걸 포기한 대가다. 이번 예제처럼 주문당 생성 이벤트 하나뿐이면 상관없지만, 한 대상에 이벤트가 여러 개 생기고 순서가 중요하다면 이 방식은 맞지 않는다.

그리고 장애가 길어지면 결국 백업 스케줄러가 대부분을 처리하게 되는데, 이건 방법 1과 같은 구조라서 복구 속도도 똑같이 느릴 것이다. 즉시 발행과 백업이 같은 이벤트를 둘 다 보내는 경우도 생길 수 있어서 중복 가능성은 방법 1보다 크다.

## 방법 3. Transaction Log Tailing (CDC)

마지막은 DB의 트랜잭션 로그를 읽는 방식이다. MySQL은 커밋된 변경을 binlog에 순서대로 남기는데, Debezium 같은 CDC 도구가 이 binlog를 따라 읽으면서 outbox 테이블에 INSERT가 생기면 그걸 Kafka로 보낸다.

이렇게 하면 앱이 하는 일은 outbox에 INSERT하는 것뿐이다. 릴레이 코드도, PENDING/PUBLISHED 같은 상태 컬럼도 필요 없다.

```kotlin
@Transactional
fun create(productId: Long, quantity: Int): Order {
    val order = orderRepository.save(Order(productId = productId, quantity = quantity))

    val event = OrderCreatedEvent(order.id, order.productId, order.quantity, order.createdAt)
    outboxEventV4Repository.save(
        OutboxEventV4(
            aggregateType = "ORDER",
            aggregateId = order.id.toString(),
            type = "OrderCreated",
            topic = ORDER_CREATED_TOPIC,
            payload = jsonMapper.writeValueAsString(event),
        ),
    )
    return order
}
```

발행은 Kafka Connect 위에서 도는 Debezium MySQL 커넥터가 맡는다. 그래서 이 방식은 앱 코드보다 인프라 구성이 핵심이다. 필요한 건 세 가지다.

1. MySQL binlog를 ROW 형식으로 켜 둔다.
2. Kafka Connect(+ Debezium)를 띄운다.
3. 커넥터를 등록한다.

### MySQL binlog 설정

Debezium은 binlog에 남은 행 단위 변경을 읽기 때문에, binlog가 켜져 있고 형식이 `ROW`여야 한다.

```yaml
services:
  mysql:
    image: mysql:8.4
    environment:
      MYSQL_ROOT_PASSWORD: root
      MYSQL_DATABASE: outbox
      MYSQL_USER: outbox
      MYSQL_PASSWORD: outbox
    command:
      - --server-id=1               # 복제 클라이언트(Debezium)가 붙으려면 서버 id가 있어야 한다
      - --log-bin=binlog            # binlog 활성화
      - --binlog-format=ROW         # 행 단위로 기록 (Debezium 필수)
      - --binlog-row-image=FULL     # 변경된 행의 모든 컬럼을 기록
```

사실 MySQL 8.0부터는 binlog가 기본으로 켜져 있고 형식도 `ROW`가 기본이라, 실습에서는 따로 넣지 않아도 동작했다. 그래도 CDC가 이 설정에 의존한다는 걸 드러내려면 명시해 두는 게 낫다. 실제로 켜져 있는지는 이렇게 확인할 수 있다.

```sql
SELECT @@log_bin, @@binlog_format, @@binlog_row_image;
-- 1, ROW, FULL
```

Debezium이 쓸 계정도 따로 만든다. binlog를 읽으려면 복제 권한이 필요하다.

```sql
CREATE USER 'debezium'@'%' IDENTIFIED BY 'debezium';
GRANT SELECT, RELOAD, SHOW DATABASES, REPLICATION SLAVE, REPLICATION CLIENT ON *.* TO 'debezium'@'%';
```

### Kafka Connect + Debezium

Debezium이 제공하는 Connect 이미지에는 MySQL 커넥터가 이미 들어 있어서, 컨테이너 하나만 추가하면 된다.

```yaml
services:
  connect:
    image: quay.io/debezium/connect:3.6.3.Final
    environment:
      BOOTSTRAP_SERVERS: kafka:29092
      GROUP_ID: outbox-connect
      # 커넥터 설정, binlog를 어디까지 읽었는지(offset), 상태를 저장할 Kafka 토픽
      CONFIG_STORAGE_TOPIC: connect_configs
      OFFSET_STORAGE_TOPIC: connect_offsets
      STATUS_STORAGE_TOPIC: connect_statuses
      # 브로커가 1대라서 복제 계수를 1로
      CONNECT_CONFIG_STORAGE_REPLICATION_FACTOR: 1
      CONNECT_OFFSET_STORAGE_REPLICATION_FACTOR: 1
      CONNECT_STATUS_STORAGE_REPLICATION_FACTOR: 1
    ports:
      - "8083:8083"
    depends_on:
      mysql:
        condition: service_healthy
      kafka:
        condition: service_healthy
```

`connect_offsets`가 중요하다. 커넥터는 binlog를 어디까지 읽었는지를 여기에 기록하고, 재시작하면 그 위치부터 이어서 읽는다. 뒤에서 보겠지만 중복 발행도 이 기록과 관련이 있다.

### 커넥터 등록

Debezium은 outbox 패턴 전용 변환기(Outbox Event Router)를 제공해서, 설정만으로 outbox 행을 원하는 토픽의 메시지로 바꿀 수 있다.

```json
{
  "connector.class": "io.debezium.connector.mysql.MySqlConnector",
  "tasks.max": "1",

  "database.hostname": "mysql",
  "database.port": "3306",
  "database.user": "debezium",
  "database.password": "debezium",
  "database.server.id": "184054",
  "database.connectionTimeZone": "Asia/Seoul",

  "topic.prefix": "outbox-cdc",
  "table.include.list": "outbox.outbox_event_v4",
  "snapshot.mode": "no_data",
  "schema.history.internal.kafka.bootstrap.servers": "kafka:29092",
  "schema.history.internal.kafka.topic": "outbox-cdc.schema-history",

  "key.converter": "org.apache.kafka.connect.storage.StringConverter",
  "value.converter": "org.apache.kafka.connect.storage.StringConverter",

  "transforms": "outbox",
  "transforms.outbox.type": "io.debezium.transforms.outbox.EventRouter",
  "transforms.outbox.table.field.event.key": "aggregate_id",
  "transforms.outbox.table.field.event.payload": "payload",
  "transforms.outbox.route.by.field": "topic",
  "transforms.outbox.route.topic.replacement": "${routedByValue}"
}
```

`aggregate_id`가 Kafka 메시지의 key, `payload`가 value가 되고, `topic` 컬럼 값으로 토픽을 정한다. `snapshot.mode: no_data`는 커넥터를 처음 등록할 때 기존 행을 다시 보내지 않고 그 시점부터 읽게 하는 설정이다. `database.server.id`는 Debezium이 MySQL에 복제 클라이언트로 붙을 때 쓰는 id라서, MySQL 서버의 `server-id`와 겹치지 않는 값을 준다.

이 설정을 Kafka Connect REST API로 등록하면 바로 binlog를 읽기 시작한다.

```bash
curl -X PUT -H 'Content-Type: application/json' \
  --data @outbox-connector.json \
  http://localhost:8083/connectors/outbox/config

curl http://localhost:8083/connectors/outbox/status
# "state":"RUNNING" 이면 정상
```

세팅하다가 한 번 막혔던 게 있는데, 커넥터 등록이 `The server time zone value 'KST' is unrecognized`로 실패했다. MySQL 컨테이너에 `TZ=Asia/Seoul`을 줬더니 서버가 타임존을 `KST`로 보고하는데, JDBC 드라이버가 이 약어를 해석하지 못하는 것이었다. 커넥터 설정에 `database.connectionTimeZone: Asia/Seoul`을 넣어서 해결했다.

### 결과

부하 테스트에서는 방법 2와 마찬가지로 전혀 밀리지 않았다.

| 항목 | 값 |
|---|---|
| 발행 | 12,000건 전부, 부하 종료와 동시에 소진 |
| 발행 지연 (평균 / p99 / 최대) | 1.2ms / 2ms / 9ms |
| 중복 | 0 |

무엇보다 binlog 순서대로 읽기 때문에 **커밋 순서가 그대로 유지된다.** 방법 2에서 포기했던 순서를 처리량과 함께 가져갈 수 있다는 게 가장 큰 장점이다.

### CDC에서도 중복은 생긴다

장애 테스트에서는 예상하지 못한 결과가 나왔다. Kafka 네트워크를 분리했다가 복구하자 이벤트가 유실되지는 않았는데, **같은 이벤트가 두 번** 발행됐다. 두 번 실행했는데 두 번 다 그랬다.

커넥터 로그를 따라가 보니 이런 순서였다.

1. 네트워크가 복구되자 메시지가 브로커에 전달되고 ack도 받았다.
2. 커넥터는 "binlog를 어디까지 읽었는지"를 Kafka의 `connect_offsets` 토픽에 기록하려 했는데, 브로커가 막 복구된 참이라 재시도 중이었다.
3. 그 사이 Kafka Connect 워커가 리밸런스를 하면서 작업을 멈췄다.
4. 다시 시작한 작업이 마지막으로 기록된 위치, 즉 이 이벤트 이전부터 다시 읽어서 한 번 더 보냈다.

방법 1에서 "발행은 했는데 PUBLISHED로 바꾸기 전에 죽는" 경우와 구조가 똑같다. 발행하는 일과 어디까지 보냈는지 기록하는 일이 원자적이지 않으면 중복은 생길 수밖에 없다. CDC라고 해서 예외가 아니었다.

Kafka Connect 컨테이너 자체를 내려 보기도 했다. 이건 CDC를 도입하면서 새로 생긴 장애 지점이다. Connect가 죽어 있는 동안 앱은 아무 문제 없이 201을 응답했는데, 발행은 전부 멈췄다. 다시 띄우자 저장해 둔 binlog 위치부터 이어서 3건이 순서대로 나갔다. 정상적으로 종료되면서 위치를 기록했기 때문에 이때는 중복이 없었다.

결국 CDC의 단점은 대부분 운영 쪽에 있다.

- Kafka Connect, Debezium, binlog 권한 같은 관리할 대상이 늘어난다.
- Connect가 죽으면 앱은 멀쩡한데 발행만 멈춘다. 앱 지표로는 알 수 없으니 커넥터 상태와 지연을 따로 모니터링해야 한다.
- 커넥터가 binlog 보존 기간보다 오래 멈춰 있으면 이어 읽을 위치가 사라진다.
- MySQL 커넥터는 binlog를 작업 하나가 순서대로 읽는다. 순서가 보장되는 이유이기도 하지만, 처리량 상한도 거기에 묶인다.

## 비교 정리

| | 직접 발행 | Polling Publisher | 즉시 발행 + 폴링 백업 | CDC |
|---|---|---|---|---|
| 브로커 장애 시 | 유실 | 복구 후 발행 | 복구 후 발행 | 복구 후 발행 (중복 발생) |
| 부하 시 적체 (200건/s) | - | 8,363건, 소진 142초 | 최대 2건 | 없음 |
| 발행 지연 | - | 정상 최대 1초, 부하 시 최대 137.9초 | ms 수준 | ms 수준 |
| 발행 순서 | - | 유지 | 보장 안 됨 | 커밋 순서 유지 |
| 전달 보장 | 없음 | at-least-once | at-least-once | at-least-once |
| 앱 코드 | 단순하지만 틀림 | outbox + 릴레이 | outbox + 즉시 발행 + 백업 | outbox INSERT만 |
| 추가 인프라 | 없음 | 없음 | 없음 | Kafka Connect + Debezium |

정리하면서 든 생각은 이렇다.

트래픽이 많지 않고 단순한 게 제일 중요하면 Polling Publisher로 충분하다. 트래픽이 어느 정도 있고 순서가 크게 중요하지 않다면 즉시 발행 + 폴링 백업이 인프라를 늘리지 않으면서 성능을 확 끌어올릴 수 있는 현실적인 선택이다. 트래픽이 크고 순서까지 필요하거나, 이미 Kafka Connect를 운영하고 있다면 그때 CDC를 검토하면 된다. CDC가 성능과 순서 면에서는 가장 좋았지만, 그것만 보고 도입하기에는 운영 부담이 꽤 크다고 느꼈다.

## 마치며

Outbox 패턴이 해 주는 건 "이벤트 유실"을 "늦거나 중복될 수 있음"으로 바꾸는 것이다. 유실은 나중에 되찾을 방법이 없지만, 늦게 오는 건 기다리면 되고 중복은 걸러내면 된다. 다루기 쉬운 문제로 바꾸는 게 핵심이다.

그리고 이번에 직접 해 보면서 가장 크게 와닿은 건, **어떤 방식을 쓰든 중복은 생긴다**는 점이다. 가장 깔끔해 보였던 CDC에서도 실제로 같은 이벤트가 두 번 나갔다. 그래서 이벤트를 받는 쪽은 같은 이벤트를 두 번 받아도 문제가 없게, 즉 멱등하게 만들어야 한다. 처리한 이벤트 id를 기록해 두고 걸러내는 Idempotent Consumer나 Inbox 패턴이 그 방법인데, 이건 다음에 따로 정리해 보려고 한다.

DB와 메시지 브로커를 2PC로 한 번에 커밋하면 되지 않느냐는 생각도 들 수 있는데, 2PC는 블로킹이나 성능, 가용성 문제 때문에 요즘 이벤트 기반 시스템에서는 거의 쓰지 않는다. 최신 Kafka에 2PC에 참여하는 기능(KIP-939)이 들어오긴 했지만, 복구 로직을 직접 구현해야 해서 일반적인 서비스에서 고를 만한 선택지는 아니라고 봤다. 결국 그래서 Outbox 패턴이 표준처럼 자리 잡은 것 같다.
