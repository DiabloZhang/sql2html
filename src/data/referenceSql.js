export const REFERENCE_SQL = String.raw`WITH payment_receive AS (
    SELECT
        item_id,
        sequence_num,
        collected_amount
    FROM partner_order_bill
    WHERE dt = '\${date}'
),
order_base AS (
    SELECT
        item_id,
        custom_ticket_id,
        tcv,
        item_service_start_date,
        item_service_end_date
    FROM partner_order_wide
    WHERE dt = '\${date}'
),
order_bill_detail AS (
    SELECT
        order_base.item_id,
        order_base.custom_ticket_id,
        order_base.tcv,
        payment_receive.sequence_num,
        payment_receive.collected_amount
    FROM order_base
    LEFT JOIN payment_receive
        ON order_base.item_id = payment_receive.item_id
),
item_collection AS (
    SELECT
        item_id,
        SUM(collected_amount) AS collected_amount,
        MAX(sequence_num) AS max_sequence_num
    FROM order_bill_detail
    GROUP BY item_id
)
SELECT
    order_bill_detail.item_id,
    order_bill_detail.custom_ticket_id,
    order_bill_detail.tcv,
    item_collection.collected_amount
FROM order_bill_detail
LEFT JOIN item_collection
    ON order_bill_detail.item_id = item_collection.item_id`;
