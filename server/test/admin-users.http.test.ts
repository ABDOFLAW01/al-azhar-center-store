import 'reflect-metadata'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { createHmac, scryptSync } from 'node:crypto'
import { NestFactory } from '@nestjs/core'
import { AppModule } from '../src/app.module'
import { DatabaseService } from '../src/database/database.service'
import { PaymentsService } from '../src/payments/payments.service'
import { test } from 'node:test'

test('admin can disable and permanently delete customer accounts safely', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'azhar-admin-test-'))
  const previousDatabase = process.env.AZHAR_STORE_DB
  const previousUploadDirectory = process.env.AZHAR_STORE_UPLOAD_DIR
  const previousApiKey = process.env.CHATBOT_API_KEY
  delete process.env.CHATBOT_API_KEY
  process.env.AZHAR_STORE_DB = join(directory, 'test.sqlite')
  process.env.AZHAR_STORE_UPLOAD_DIR = join(directory, 'site-content')

  const app = await NestFactory.create(AppModule, { logger: false })
  try {
    await app.listen(0, '127.0.0.1')
    const address = app.getHttpServer().address() as AddressInfo
    const baseUrl = `http://127.0.0.1:${address.port}`
    const database = app.get(DatabaseService)

    async function request(path: string, method = 'GET', body?: unknown, cookie?: string) {
      const response = await fetch(`${baseUrl}${path}`, {
        method,
        headers: {
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
          ...(cookie ? { Cookie: cookie } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      })
      const contentType = response.headers.get('content-type') || ''
      const data = contentType.includes('application/json') ? await response.json() as any : null
      return { response, data }
    }

    async function register(email: string) {
      const result = await request('/api/auth/register', 'POST', {
        name: email,
        email,
        phone: '01000000000',
        password: 'TestPass1234',
      })
      assert.equal(result.response.status, 201, JSON.stringify(result.data))
      return result.response.headers.get('set-cookie')?.split(';', 1)[0] ?? ''
    }

    const adminCookie = await register('admin@example.test')
    const customerCookie = await register('customer@example.test')
    const otherCustomerCookie = await register('other@example.test')
    const adminId = database.db.prepare('SELECT id FROM users WHERE email=?').get('admin@example.test') as { id: string }
    const customerId = database.db.prepare('SELECT id FROM users WHERE email=?').get('customer@example.test') as { id: string }
    database.db.prepare("UPDATE users SET role='ADMIN' WHERE id=?").run(adminId.id)

    const recordedTouch = await request('/api/analytics/touch', 'POST', { page: '/catalog', target: 'nav-button' })
    assert.equal(recordedTouch.response.status, 201)
    await request('/api/analytics/touch', 'POST', { page: '/catalog', target: 'nav-button' })
    const recordedFunnelEvent = await request('/api/analytics/touch', 'POST', { page: '/product/:id', target: 'event-view-content-facebook' })
    assert.equal(recordedFunnelEvent.response.status, 201)
    await request('/api/analytics/touch', 'POST', { page: '/about', target: 'home-primary-button' })
    const unauthorizedAnalytics = await request('/api/admin/analytics/touches')
    assert.equal(unauthorizedAnalytics.response.status, 403)
    const touchAnalytics = await request('/api/admin/analytics/touches', 'GET', undefined, adminCookie)
    assert.equal(touchAnalytics.data.total, 4)
    assert.deepEqual(touchAnalytics.data.byPage.map((item: any) => [item.page, item.count]), [['/catalog', 2], ['/about', 1], ['/product/:id', 1]])
    assert.ok(touchAnalytics.data.byEvent.some((item: any) => item.target === 'event-view-content-facebook' && item.count === 1))
    const unauthorizedTouchReset = await request('/api/admin/analytics/touches', 'DELETE')
    assert.equal(unauthorizedTouchReset.response.status, 403)
    const clearedTouches = await request('/api/admin/analytics/touches', 'DELETE', undefined, adminCookie)
    assert.equal(clearedTouches.response.status, 200)
    const touchesAfterReset = await request('/api/admin/analytics/touches', 'GET', undefined, adminCookie)
    assert.equal(touchesAfterReset.data.total, 0)
    assert.deepEqual(touchesAfterReset.data.byPage, [])
    assert.deepEqual(touchesAfterReset.data.byEvent, [])

    database.db.prepare('INSERT INTO chatbot_audit (id,question,reply,model,created_at) VALUES (?,?,?,?,?)')
      .run('audit-1', 'Question', 'Reply', 'test-model', new Date().toISOString())
    const unauthorizedChatLogs = await request('/api/admin/chatbot/logs')
    assert.equal(unauthorizedChatLogs.response.status, 403)
    const chatLogs = await request('/api/admin/chatbot/logs', 'GET', undefined, adminCookie)
    assert.equal(chatLogs.data.length, 1)
    assert.equal(chatLogs.data[0].reply, 'Reply')
    const clearedChatLogs = await request('/api/admin/chatbot/logs', 'DELETE', undefined, adminCookie)
    assert.equal(clearedChatLogs.response.status, 200)

    const presenceBefore = await request('/api/admin/users', 'GET', undefined, adminCookie)
    assert.equal(presenceBefore.data.find((account: any) => account.id === customerId.id).is_online, 1)
    database.db.prepare('UPDATE sessions SET last_seen_at=? WHERE user_id=?')
      .run(new Date(Date.now() - 3 * 60 * 1000).toISOString(), customerId.id)
    const presenceAfterTimeout = await request('/api/admin/users', 'GET', undefined, adminCookie)
    assert.equal(presenceAfterTimeout.data.find((account: any) => account.id === customerId.id).is_online, 0)
    const heartbeat = await request('/api/auth/presence', 'POST', {}, customerCookie)
    assert.equal(heartbeat.response.status, 201)
    const presenceAfterHeartbeat = await request('/api/admin/users', 'GET', undefined, adminCookie)
    assert.equal(presenceAfterHeartbeat.data.find((account: any) => account.id === customerId.id).is_online, 1)

    const categoryId = 'test-category'
    database.db.prepare('INSERT INTO categories (id,name,slug,sort_order) VALUES (?,?,?,?)')
      .run(categoryId, 'Test', 'test-category', 0)
    const updatedCategory = await request(`/api/admin/categories/${categoryId}`, 'PATCH', { name: 'Edited Test', slug: '' }, adminCookie)
    assert.equal(updatedCategory.response.status, 200)
    assert.equal(updatedCategory.data.name, 'Edited Test')
    assert.equal(updatedCategory.data.slug, 'edited-test')
    const productId = 'test-product'
    database.db.prepare(`
      INSERT INTO products (id,category_id,name,description,price,stock,created_at)
      VALUES (?,?,?,?,?,?,?)
    `).run(productId, categoryId, 'Test item', '', 100, 3, new Date().toISOString())
    const priceOnRequestProduct = await request('/api/admin/products', 'POST', {
      name: 'Price on request item',
      categoryId,
      stock: 4,
      isActive: true,
    }, adminCookie)
    assert.equal(priceOnRequestProduct.response.status, 201)
    assert.equal(priceOnRequestProduct.data.price, 0)
    assert.equal(priceOnRequestProduct.data.price_on_request, 1)
    const bundleProduct = await request('/api/admin/products', 'POST', {
      name: 'Test bundle',
      categoryId,
      price: 300,
      stock: 5,
      isBundle: true,
    }, adminCookie)
    assert.equal(bundleProduct.response.status, 201)
    assert.equal(bundleProduct.data.is_bundle, 1)
    const updatedBundle = await request(`/api/admin/products/${bundleProduct.data.id}`, 'PATCH', {
      isBundle: false,
    }, adminCookie)
    assert.equal(updatedBundle.data.is_bundle, 0)
    const publicProducts = await request('/api/products')
    assert.equal(publicProducts.data.find((item: any) => item.id === priceOnRequestProduct.data.id).price_on_request, 1)
    const orderWithoutPrice = await request('/api/orders', 'POST', {
      customerName: 'Customer',
      phone: '01000000000',
      address: 'Test address',
      city: 'Test city',
      items: [{ id: priceOnRequestProduct.data.id, quantity: 1 }],
    }, customerCookie)
    assert.equal(orderWithoutPrice.response.status, 400)
    const priceAdded = await request(`/api/admin/products/${priceOnRequestProduct.data.id}`, 'PATCH', {
      price: 250,
      priceOnRequest: false,
    }, adminCookie)
    assert.equal(priceAdded.data.price, 250)
    assert.equal(priceAdded.data.price_on_request, 0)

    const additionalProducts = []
    for (let index = 1; index <= 6; index += 1) {
      const created = await request('/api/admin/products', 'POST', {
        name: `Additional product ${index}`,
        categoryId,
        price: index * 10,
        stock: 2,
        isActive: true,
      }, adminCookie)
      assert.equal(created.response.status, 201)
      additionalProducts.push(created.data)
    }
    const allAdminProducts = await request('/api/admin/products', 'GET', undefined, adminCookie)
    for (const product of [productId, priceOnRequestProduct.data.id, ...additionalProducts.map((item: any) => item.id)]) {
      assert.ok(allAdminProducts.data.some((item: any) => item.id === product), `Missing product ${product} after adding products`)
    }
    const allPublicProducts = await request('/api/products')
    for (const product of additionalProducts) {
      assert.ok(allPublicProducts.data.some((item: any) => item.id === product.id), `Missing published product ${product.id}`)
    }

    const paymentOptionsBeforeSetup = await request('/api/payments/options')
    assert.deepEqual(paymentOptionsBeforeSetup.data.methods, ['COD'])
    const unavailablePaymob = await request('/api/orders', 'POST', {
      customerName: 'Customer',
      customerEmail: 'customer@example.test',
      phone: '01000000000',
      address: 'Test address',
      city: 'Test city',
      paymentMethod: 'PAYMOB',
      items: [{ id: productId, quantity: 1 }],
    })
    assert.equal(unavailablePaymob.response.status, 503)
    assert.equal((database.db.prepare('SELECT stock FROM products WHERE id=?').get(productId) as { stock: number }).stock, 3)

    const order = await request('/api/orders', 'POST', {
      customerName: 'Customer',
      phone: '01000000000',
      address: 'Test address',
      city: 'Test city',
      items: [{ id: productId, quantity: 1 }],
    }, customerCookie)
    assert.equal(order.response.status, 201)
    assert.equal(order.data.payment_method, 'COD')
    assert.equal(order.data.payment_status, 'NOT_REQUIRED')
    assert.equal(order.data.whatsapp_marketing_opt_in, 0)
    const anonymousOrderLookup = await request(`/api/orders/${order.data.id}`)
    assert.equal(anonymousOrderLookup.response.status, 404)
    const otherCustomerOrderLookup = await request(`/api/orders/${order.data.id}`, 'GET', undefined, otherCustomerCookie)
    assert.equal(otherCustomerOrderLookup.response.status, 404)
    const ownerOrderLookup = await request(`/api/orders/${order.data.id}`, 'GET', undefined, customerCookie)
    assert.equal(ownerOrderLookup.response.status, 200)
    assert.equal(ownerOrderLookup.data.address, 'Test address')
    const adminOrderLookup = await request(`/api/orders/${order.data.id}`, 'GET', undefined, adminCookie)
    assert.equal(adminOrderLookup.response.status, 200)
    const ordersBeforeDelivery = await request('/api/admin/orders', 'GET', undefined, adminCookie)
    assert.ok(ordersBeforeDelivery.data.some((item: any) => item.id === order.data.id))
    const preDeliveryOrder = await request('/api/orders', 'POST', {
      customerName: 'Customer',
      phone: '01000000000',
      address: 'Test address',
      city: 'Test city',
      items: [{ id: additionalProducts[2].id, quantity: 1 }],
    }, customerCookie)
    assert.equal(preDeliveryOrder.response.status, 201)
    const reviewBeforeDelivery = await request('/api/reviews', 'POST', {
      productId: additionalProducts[2].id,
      orderId: preDeliveryOrder.data.id,
      rating: 5,
      comment: 'Not delivered yet',
    }, customerCookie)
    assert.equal(reviewBeforeDelivery.response.status, 403)
    const deliveredOrder = await request(`/api/admin/orders/${order.data.id}/status`, 'PATCH', { status: 'DELIVERED' }, adminCookie)
    assert.equal(deliveredOrder.data.status, 'DELIVERED')
    const eligibleReview = await request(`/api/reviews/eligible/${productId}`, 'GET', undefined, customerCookie)
    assert.equal(eligibleReview.data.orderId, order.data.id)
    const createdReview = await request('/api/reviews', 'POST', {
      productId,
      orderId: order.data.id,
      rating: 5,
      comment: 'Verified review',
    }, customerCookie)
    assert.equal(createdReview.response.status, 201)
    assert.equal(createdReview.data.verified, true)
    const duplicateReview = await request('/api/reviews', 'POST', {
      productId,
      orderId: order.data.id,
      rating: 5,
    }, customerCookie)
    assert.equal(duplicateReview.response.status, 400)
    const reviewSummary = await request(`/api/reviews/product/${productId}`)
    assert.equal(reviewSummary.data.count, 1)
    assert.equal(reviewSummary.data.average, 5)
    assert.equal(reviewSummary.data.reviews[0].comment, 'Verified review')
    const noMoreEligibleReview = await request(`/api/reviews/eligible/${productId}`, 'GET', undefined, customerCookie)
    assert.equal(noMoreEligibleReview.data.orderId, null)
    const ordersAfterDelivery = await request('/api/admin/orders', 'GET', undefined, adminCookie)
    assert.ok(!ordersAfterDelivery.data.some((item: any) => item.id === order.data.id))
    assert.equal((database.db.prepare('SELECT status FROM orders WHERE id=?').get(order.data.id) as { status: string }).status, 'DELIVERED')

    const guestOrder = await request('/api/orders', 'POST', {
      customerName: 'Guest Customer',
      phone: '01000000000',
      address: 'Private guest address',
      city: 'Test city',
      whatsappMarketingOptIn: true,
      items: [{ id: additionalProducts[0].id, quantity: 1 }],
    })
    assert.equal(guestOrder.response.status, 201)
    assert.equal(typeof guestOrder.data.trackingToken, 'string')
    assert.equal((database.db.prepare('SELECT whatsapp_marketing_opt_in FROM orders WHERE id=?').get(guestOrder.data.id) as { whatsapp_marketing_opt_in: number }).whatsapp_marketing_opt_in, 1)
    const guestTrackingSecret = database.db.prepare('SELECT token_hash FROM guest_order_tracking WHERE order_id=?').get(guestOrder.data.id) as { token_hash: string }
    assert.notEqual(guestTrackingSecret.token_hash, guestOrder.data.trackingToken)
    const invalidGuestTracking = await request('/api/orders/track', 'POST', {
      orderId: guestOrder.data.id,
      trackingToken: 'invalid-token',
    })
    assert.equal(invalidGuestTracking.response.status, 404)
    const validGuestTracking = await request('/api/orders/track', 'POST', {
      orderId: guestOrder.data.id,
      trackingToken: guestOrder.data.trackingToken,
    })
    assert.equal(validGuestTracking.response.status, 201)
    assert.equal(validGuestTracking.data.status, 'PENDING')
    assert.equal(validGuestTracking.data.items[0].quantity, 1)
    assert.equal('address' in validGuestTracking.data, false)
    assert.equal('phone' in validGuestTracking.data, false)
    assert.equal('customer_name' in validGuestTracking.data, false)
    const orderWithInvalidConsent = await request('/api/orders', 'POST', {
      customerName: 'Guest Customer',
      phone: '01000000000',
      address: 'Test address',
      city: 'Test city',
      whatsappMarketingOptIn: 'yes',
      items: [{ id: additionalProducts[1].id, quantity: 1 }],
    })
    assert.equal(orderWithInvalidConsent.response.status, 400)

    const paymobEnvironment = [
      'PAYMOB_API_KEY','PAYMOB_INTEGRATION_ID','PAYMOB_IFRAME_ID','PAYMOB_HMAC_SECRET',
      'PAYMOB_NOTIFICATION_URL','PAYMOB_RETURN_URL',
    ]
    const previousPaymobEnvironment = new Map(paymobEnvironment.map((key) => [key, process.env[key]]))
    for (const [key, value] of Object.entries({
      PAYMOB_API_KEY: 'test-paymob-api-key',
      PAYMOB_INTEGRATION_ID: '12345',
      PAYMOB_IFRAME_ID: '67890',
      PAYMOB_HMAC_SECRET: 'test-paymob-hmac-secret',
      PAYMOB_NOTIFICATION_URL: 'https://store.example.test/api/payments/paymob/webhook',
      PAYMOB_RETURN_URL: 'https://store.example.test/payment-result',
    })) process.env[key] = value
    const originalFetch = globalThis.fetch
    let remoteOrderId = 987650
    let paymentKeyRequest: Record<string, any> | undefined
    globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (!url.startsWith('https://accept.paymob.com/api/')) {
        return originalFetch.call(globalThis, input, init)
      }
      if (url.endsWith('/auth/tokens')) return new Response(JSON.stringify({ token: 'test-auth-token' }), { status: 200 })
      if (url.endsWith('/ecommerce/orders')) {
        remoteOrderId += 1
        return new Response(JSON.stringify({ id: remoteOrderId }), { status: 201 })
      }
      if (url.endsWith('/acceptance/payment_keys')) {
        paymentKeyRequest = JSON.parse(String(init?.body)) as Record<string, any>
        return new Response(JSON.stringify({ token: 'test-payment-token' }), { status: 201 })
      }
      return new Response('{}', { status: 404 })
    }
    try {
      const paymentOptionsAfterSetup = await request('/api/payments/options')
      assert.deepEqual(paymentOptionsAfterSetup.data.methods, ['COD', 'PAYMOB'])
      const onlineOrder = await request('/api/orders', 'POST', {
        customerName: 'Customer',
        customerEmail: 'customer@example.test',
        phone: '01000000000',
        address: 'Test address',
        city: 'Test city',
        paymentMethod: 'PAYMOB',
        items: [{ id: productId, quantity: 1 }],
      })
      assert.equal(onlineOrder.response.status, 201)
      assert.match(onlineOrder.data.checkoutUrl, /accept\.paymob\.com\/api\/acceptance\/iframes\/67890/)
      assert.equal(onlineOrder.data.payment_status, 'PENDING')
      assert.equal(onlineOrder.data.payment_method, 'PAYMOB')
      assert.equal(paymentKeyRequest?.amount_cents, onlineOrder.data.total * 100)
      assert.match(paymentKeyRequest?.redirection_url, new RegExp(`order_ref=${onlineOrder.data.id}`))
      assert.equal((database.db.prepare('SELECT stock FROM products WHERE id=?').get(productId) as { stock: number }).stock, 1)

      const transaction = {
        amount_cents: onlineOrder.data.total * 100,
        created_at: new Date().toISOString(),
        currency: 'EGP',
        error_occured: false,
        has_parent_transaction: false,
        id: 556677,
        integration_id: 12345,
        is_3d_secure: true,
        is_auth: true,
        is_capture: true,
        is_refunded: false,
        is_standalone_payment: true,
        is_voided: false,
        order: { id: remoteOrderId, merchant_order_id: onlineOrder.data.id },
        owner: 123,
        pending: false,
        source_data: { pan: '2345', sub_type: 'card', type: 'card' },
        success: true,
      }
      const signTransaction = (value: typeof transaction) => {
        const fields = [
          value.amount_cents,value.created_at,value.currency,value.error_occured,
          value.has_parent_transaction,value.id,value.integration_id,value.is_3d_secure,
          value.is_auth,value.is_capture,value.is_refunded,value.is_standalone_payment,
          value.is_voided,value.order.id,value.owner,value.pending,
          value.source_data.pan,value.source_data.sub_type,value.source_data.type,value.success,
        ]
        return createHmac('sha512', 'test-paymob-hmac-secret')
          .update(fields.map((field) => String(field)).join(''))
          .digest('hex')
      }
      const hmac = signTransaction(transaction)
      const invalidWebhook = await request(`/api/payments/paymob/webhook?hmac=${'0'.repeat(128)}`, 'POST', { obj: transaction })
      assert.equal(invalidWebhook.response.status, 401)
      const webhook = await request(`/api/payments/paymob/webhook?hmac=${hmac}`, 'POST', { obj: transaction })
      assert.equal(webhook.response.status, 201)
      const paidStatus = await request(`/api/payments/status/${onlineOrder.data.id}`)
      assert.equal(paidStatus.data.paymentStatus, 'PAID')
      assert.equal(paidStatus.data.orderStatus, 'CONFIRMED')
      const duplicateWebhook = await request(`/api/payments/paymob/webhook?hmac=${hmac}`, 'POST', { obj: transaction })
      assert.equal(duplicateWebhook.response.status, 201)
      assert.equal((database.db.prepare('SELECT stock FROM products WHERE id=?').get(productId) as { stock: number }).stock, 1)

      const failedOrder = await request('/api/orders', 'POST', {
        customerName: 'Customer',
        customerEmail: 'customer@example.test',
        phone: '01000000000',
        address: 'Test address',
        city: 'Test city',
        paymentMethod: 'PAYMOB',
        items: [{ id: productId, quantity: 1 }],
      })
      assert.equal(failedOrder.response.status, 201)
      const failedTransaction = {
        ...transaction,
        created_at: new Date().toISOString(),
        error_occured: true,
        id: 556678,
        order: { id: Number(failedOrder.data.payment_reference), merchant_order_id: failedOrder.data.id },
        success: false,
      }
      const failedHmac = signTransaction(failedTransaction)
      const failureWebhook = await request(`/api/payments/paymob/webhook?hmac=${failedHmac}`, 'POST', { obj: failedTransaction })
      assert.equal(failureWebhook.response.status, 201)
      const failedStatus = await request(`/api/payments/status/${failedOrder.data.id}`)
      assert.equal(failedStatus.data.paymentStatus, 'FAILED')
      assert.equal(failedStatus.data.orderStatus, 'CANCELLED')
      assert.equal((database.db.prepare('SELECT stock FROM products WHERE id=?').get(productId) as { stock: number }).stock, 1)

      const expiredOrder = await request('/api/orders', 'POST', {
        customerName: 'Customer',
        customerEmail: 'customer@example.test',
        phone: '01000000000',
        address: 'Test address',
        city: 'Test city',
        paymentMethod: 'PAYMOB',
        items: [{ id: productId, quantity: 1 }],
      })
      assert.equal(expiredOrder.response.status, 201)
      database.db.prepare('UPDATE orders SET payment_expires_at=? WHERE id=?')
        .run(new Date(Date.now() - 1000).toISOString(), expiredOrder.data.id)
      await app.get(PaymentsService).expirePendingPayments()
      const expiredStatus = await request(`/api/payments/status/${expiredOrder.data.id}`)
      assert.equal(expiredStatus.data.paymentStatus, 'EXPIRED')
      assert.equal(expiredStatus.data.orderStatus, 'CANCELLED')
      assert.equal((database.db.prepare('SELECT stock FROM products WHERE id=?').get(productId) as { stock: number }).stock, 1)

      const unauthorizedProductDelete = await request(`/api/admin/products/${productId}/permanent`, 'DELETE')
      assert.equal(unauthorizedProductDelete.response.status, 403)
      const deletedProduct = await request(`/api/admin/products/${productId}/permanent`, 'DELETE', undefined, adminCookie)
      assert.equal(deletedProduct.response.status, 200)
      assert.equal(database.db.prepare('SELECT id FROM products WHERE id=?').get(productId), undefined)
      const retainedProductOrder = database.db.prepare(`
        SELECT product_id,product_name,quantity,unit_price FROM order_items WHERE order_id=? AND product_name=?
      `).get(order.data.id, 'Test item') as { product_id: string | null; product_name: string; quantity: number; unit_price: number }
      assert.equal(retainedProductOrder.product_id, null)
      assert.equal(retainedProductOrder.product_name, 'Test item')
      assert.equal(retainedProductOrder.quantity, 1)
      assert.equal(retainedProductOrder.unit_price, 100)
    } finally {
      globalThis.fetch = originalFetch
      for (const [key, value] of previousPaymobEnvironment) {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
    }

    const disabled = await request(`/api/admin/users/${customerId.id}/status`, 'PATCH', { status: 'DISABLED' }, adminCookie)
    assert.equal(disabled.response.status, 200)
    assert.equal(disabled.data.account_status, 'DISABLED')
    const disabledList = await request('/api/admin/users', 'GET', undefined, adminCookie)
    assert.equal(disabledList.data.find((account: any) => account.id === customerId.id).account_status, 'DISABLED')
    assert.equal(disabledList.data.find((account: any) => account.id === customerId.id).is_online, 0)

    const settings = await request('/api/admin/settings', 'PATCH', {
      home_title: 'سنتر تجريبي',
      department_books_title: 'كتب المركز',
      store_email: 'store@example.test',
      store_facebook: 'https://www.facebook.com/alazhar.center.eg/',
      store_instagram: 'https://www.instagram.com/alazhar.center.eg/',
      store_youtube: 'https://www.youtube.com/@AlAzharCenter',
      store_map_url: 'https://maps.app.goo.gl/n78L79Ru6HRC6uP3A',
      store_address: 'شارع المركز، شبين القناطر',
      site_accent_color: '#245a3d',
      site_button_shape: 'pill',
      site_button_alignment: 'center',
      page_designs: JSON.stringify({
        home: {
          background: '#f3f5f0', radius: 8, depth: 4,
          offsets: { 'home-hero': { x: 25, y: -15 } },
          items: { 'item-a1b2c3': { color: '#245a3d', fontSize: 24, fontWeight: 700, radius: 8, text: { ar: 'عنوان مخصص', en: 'Custom heading' } } },
        },
      }),
    }, adminCookie)
    assert.equal(settings.response.status, 200)
    assert.equal(settings.data.home_title, 'سنتر تجريبي')
    assert.equal(settings.data.department_books_title, 'كتب المركز')
    assert.equal(settings.data.store_email, 'store@example.test')
    assert.equal(settings.data.store_facebook, 'https://www.facebook.com/alazhar.center.eg/')
    assert.equal(settings.data.store_instagram, 'https://www.instagram.com/alazhar.center.eg/')
    assert.equal(settings.data.store_youtube, 'https://www.youtube.com/@AlAzharCenter')
    assert.equal(settings.data.store_map_url, 'https://maps.app.goo.gl/n78L79Ru6HRC6uP3A')
    assert.equal(settings.data.store_address, 'شارع المركز، شبين القناطر')
    assert.equal(settings.data.site_accent_color, '#245a3d')
    assert.equal(settings.data.site_button_shape, 'pill')
    assert.equal(settings.data.site_button_alignment, 'center')
    assert.deepEqual(JSON.parse(settings.data.page_designs), {
      home: {
        background: '#f3f5f0', radius: 8, depth: 4,
        offsets: { 'home-hero': { x: 25, y: -15 } },
        items: { 'item-a1b2c3': { color: '#245a3d', fontSize: 24, fontWeight: 700, radius: 8, text: { ar: 'عنوان مخصص', en: 'Custom heading' } } },
      },
    })
    const unsupportedSetting = await request('/api/admin/settings', 'PATCH', { ignored_setting: 'must not be stored' }, adminCookie)
    assert.equal(unsupportedSetting.response.status, 400)
    const invalidColor = await request('/api/admin/settings', 'PATCH', { site_accent_color: 'not-a-color' }, adminCookie)
    assert.equal(invalidColor.response.status, 400)
    const invalidButtonShape = await request('/api/admin/settings', 'PATCH', { site_button_shape: 'wavy' }, adminCookie)
    assert.equal(invalidButtonShape.response.status, 400)
    const invalidButtonAlignment = await request('/api/admin/settings', 'PATCH', { site_button_alignment: 'outside' }, adminCookie)
    assert.equal(invalidButtonAlignment.response.status, 400)
    const invalidPageDesign = await request('/api/admin/settings', 'PATCH', {
      page_designs: JSON.stringify({ home: { background: 'url(javascript:alert(1))' } }),
    }, adminCookie)
    assert.equal(invalidPageDesign.response.status, 400)
    const invalidPageOffset = await request('/api/admin/settings', 'PATCH', {
      page_designs: JSON.stringify({ home: { offsets: { 'home-hero': { x: 301, y: 0 } } } }),
    }, adminCookie)
    assert.equal(invalidPageOffset.response.status, 400)
    const invalidPageDesignItem = await request('/api/admin/settings', 'PATCH', {
      page_designs: JSON.stringify({ home: { items: { 'item-a1b2c3': { color: 'not-a-color' } } } }),
    }, adminCookie)
    assert.equal(invalidPageDesignItem.response.status, 400)
    const invalidSocialLink = await request('/api/admin/settings', 'PATCH', { store_instagram: 'https://example.test/profile' }, adminCookie)
    assert.equal(invalidSocialLink.response.status, 400)

    const unauthorizedImage = await request('/api/admin/content-image', 'POST', {
      dataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l2cAAAAASUVORK5CYII=',
    })
    assert.equal(unauthorizedImage.response.status, 403)
    const uploadedImage = await request('/api/admin/content-image', 'POST', {
      dataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l2cAAAAASUVORK5CYII=',
    }, adminCookie)
    assert.equal(uploadedImage.response.status, 201)
    const publicImage = await request(uploadedImage.data.imageUrl)
    assert.equal(publicImage.response.status, 200)
    assert.match(publicImage.response.headers.get('content-type') || '', /image\/png/)
    assert.ok((await publicImage.response.arrayBuffer()).byteLength > 0)

    const initialSiteContent = await request('/api/admin/site-sections', 'GET', undefined, adminCookie)
    assert.equal(initialSiteContent.response.status, 200)
    assert.ok(initialSiteContent.data.length >= 6)
    const createdSection = await request('/api/admin/site-sections', 'POST', {
      kind: 'SECTION',
      title: 'خدمات المركز',
      description: 'طباعة الإجازات والمتون',
      isVisible: true,
    }, adminCookie)
    assert.equal(createdSection.response.status, 201)
    assert.equal(createdSection.data.title, 'خدمات المركز')
    const createdImage = await request('/api/admin/site-sections', 'POST', {
      kind: 'IMAGE',
      title: 'صورة جديدة',
      imageUrl: uploadedImage.data.imageUrl,
      isVisible: true,
    }, adminCookie)
    assert.equal(createdImage.response.status, 201)
    const publicContent = await request('/api/site-sections')
    assert.ok(publicContent.data.some((item: any) => item.id === createdSection.data.id))
    const hiddenSection = await request(`/api/admin/site-sections/${createdSection.data.id}`, 'PATCH', { isVisible: false }, adminCookie)
    assert.equal(hiddenSection.response.status, 200)
    assert.equal(hiddenSection.data.is_visible, 0)
    const publicContentAfterHide = await request('/api/site-sections')
    assert.ok(!publicContentAfterHide.data.some((item: any) => item.id === createdSection.data.id))
    const editedImage = await request(`/api/admin/site-sections/${createdImage.data.id}`, 'PATCH', { title: 'صورة معدلة' }, adminCookie)
    assert.equal(editedImage.data.title, 'صورة معدلة')
    const deletedImage = await request(`/api/admin/site-sections/${createdImage.data.id}`, 'DELETE', undefined, adminCookie)
    assert.equal(deletedImage.response.status, 200)
    assert.ok(!database.db.prepare('SELECT id FROM site_content WHERE id=?').get(createdImage.data.id))

    const deniedLogin = await request('/api/auth/login', 'POST', { email: 'customer@example.test', password: 'TestPass1234' })
    assert.equal(deniedLogin.response.status, 401)
    const expiredSession = await request('/api/auth/me', 'GET', undefined, customerCookie)
    assert.equal(expiredSession.data.user, null)

    const reactivated = await request(`/api/admin/users/${disabled.data.id}/status`, 'PATCH', { status: 'ACTIVE' }, adminCookie)
    assert.equal(reactivated.response.status, 200)
    assert.equal(reactivated.data.account_status, 'ACTIVE')
    const activeList = await request('/api/admin/users', 'GET', undefined, adminCookie)
    assert.equal(activeList.data.find((account: any) => account.id === customerId.id).account_status, 'ACTIVE')

    const deleted = await request(`/api/admin/users/${disabled.data.id}`, 'DELETE', undefined, adminCookie)
    assert.equal(deleted.response.status, 200)
    assert.equal(database.db.prepare('SELECT id FROM users WHERE id=?').get(disabled.data.id), undefined)
    const retainedOrder = database.db.prepare('SELECT user_id FROM orders WHERE id=?').get(order.data.id) as { user_id: string | null }
    assert.equal(retainedOrder.user_id, null)

    const adminChat = await request('/api/chatbot/message', 'POST', { message: 'Hello' })
    assert.equal(adminChat.response.status, 503)
  } finally {
    await app.close()
    if (previousDatabase === undefined) delete process.env.AZHAR_STORE_DB
    else process.env.AZHAR_STORE_DB = previousDatabase
    if (previousUploadDirectory === undefined) delete process.env.AZHAR_STORE_UPLOAD_DIR
    else process.env.AZHAR_STORE_UPLOAD_DIR = previousUploadDirectory
    if (previousApiKey === undefined) delete process.env.CHATBOT_API_KEY
    else process.env.CHATBOT_API_KEY = previousApiKey
    rmSync(directory, { recursive: true, force: true })
  }
})
