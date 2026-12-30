# Inventario de 101 rutas de negocio

Acceso declarado en routes/. No garantiza que el recurso pertenezca al solicitante. Se excluye GET / de bienvenida.

| Verbo | Ruta | Acceso | Archivo |
|---|---|---|---|
| POST | /api/raffle-numbers/generate-raffle-numbers | Admin | raffle.routes.js |
| GET | /api/raffle-numbers/raffle-numbers | Cliente o admin | raffle.routes.js |
| GET | /api/raffle-numbers/raffle-numbers/export | Admin | raffle.routes.js |
| GET | /api/raffle-numbers/by-dni | Sin middleware | raffle.routes.js |
| GET | /api/raffle-numbers/dni/:dni | Cliente o admin | raffle.routes.js |
| GET | /api/raffle-numbers/report/:eventId | Admin | raffle.routes.js |
| POST | /api/raffle-numbers/events/:eventId/generate-block | Admin | raffle.routes.js |
| GET | /api/raffle-numbers/events/:eventId/pool-summary | Cliente o admin | raffle.routes.js |
| POST | /api/users | Sin middleware | user.routes.js |
| GET | /api/users/code/:dni | Sin middleware | user.routes.js |
| GET | /api/users | Admin | user.routes.js |
| GET | /api/users/event/code/:code | Admin | user.routes.js |
| GET | /api/users/:id | Admin | user.routes.js |
| PUT | /api/users/:id | Admin | user.routes.js |
| DELETE | /api/users/:id | Admin | user.routes.js |
| POST | /api/users/send-entry-qr | Admin | user.routes.js |
| GET | /api/events/public-events | Sin middleware | event.routes.js |
| GET | /api/events/available-tickets/:id | Sin middleware | event.routes.js |
| GET | /api/events/:id/user-ticket-summary | Admin | event.routes.js |
| GET | /api/events/:id/user-ticket-summary/export | Admin | event.routes.js |
| GET | /api/events | Admin | event.routes.js |
| POST | /api/events | Admin | event.routes.js |
| GET | /api/events/:id | Admin | event.routes.js |
| PUT | /api/events/:id | Admin | event.routes.js |
| DELETE | /api/events/:id | Admin | event.routes.js |
| GET | /api/products/public-products | Sin middleware | product.routes.js |
| GET | /api/products/public-products-jlo | Sin middleware | product.routes.js |
| GET | /api/products | Admin | product.routes.js |
| GET | /api/products/:id | Admin | product.routes.js |
| POST | /api/products | Admin | product.routes.js |
| PUT | /api/products/:id | Admin | product.routes.js |
| DELETE | /api/products/:id | Admin | product.routes.js |
| GET | /api/vehicles/used-public-vehicles | Sin middleware | vehicle.routes.js |
| GET | /api/vehicles/new-public-vehicles | Sin middleware | vehicle.routes.js |
| GET | /api/vehicles/used-vehicles | Admin | vehicle.routes.js |
| GET | /api/vehicles/new-vehicles | Admin | vehicle.routes.js |
| GET | /api/vehicles | Admin | vehicle.routes.js |
| GET | /api/vehicles/:id | Admin | vehicle.routes.js |
| POST | /api/vehicles | Admin | vehicle.routes.js |
| PUT | /api/vehicles/:id | Admin | vehicle.routes.js |
| DELETE | /api/vehicles/:id | Admin | vehicle.routes.js |
| POST | /api/auth/login | Sin middleware | auth.routes.js |
| POST | /api/clients/register | Sin middleware | client.routes.js |
| GET | /api/clients/verify-email | Sin middleware | client.routes.js |
| POST | /api/clients/:id/verify | Admin | client.routes.js |
| POST | /api/clients/:id/unverify | Admin | client.routes.js |
| POST | /api/clients/login | Sin middleware | client.routes.js |
| POST | /api/clients/resend-verification | Sin middleware | client.routes.js |
| PATCH | /api/clients/profile/:id/deactivate | Cliente o admin | client.routes.js |
| PATCH | /api/clients/profile/:id/reactivate | Cliente o admin | client.routes.js |
| GET | /api/clients/profile/me | Cliente | client.routes.js |
| GET | /api/clients/profile/:id | Cliente o admin | client.routes.js |
| PUT | /api/clients/profile/:id | Cliente o admin | client.routes.js |
| PUT | /api/clients/change-password/:id | Cliente o admin | client.routes.js |
| POST | /api/clients/forgot-password | Sin middleware | client.routes.js |
| GET | /api/clients/participation/:dni | Cliente o admin | client.routes.js |
| GET | /api/clients | Admin | client.routes.js |
| DELETE | /api/clients/:id | Admin | client.routes.js |
| GET | /api/clients/lookup/:dni | Admin | client.routes.js |
| POST | /api/plans | Admin | plan.routes.js |
| GET | /api/plans | Admin | plan.routes.js |
| GET | /api/plans/activeList | Sin middleware | plan.routes.js |
| GET | /api/plans/:id | Cliente o admin | plan.routes.js |
| PUT | /api/plans/:id | Admin | plan.routes.js |
| PATCH | /api/plans/:id/toggle | Admin | plan.routes.js |
| DELETE | /api/plans/:id | Admin | plan.routes.js |
| GET | /api/brands | Admin | brand.routes.js |
| POST | /api/brands | Admin | brand.routes.js |
| DELETE | /api/brands/:name | Admin | brand.routes.js |
| GET | /api/entry-passes/me | Cliente | entrypass.routes.js |
| GET | /api/entry-passes/me/tickets.pdf | Cliente | entrypass.routes.js |
| GET | /api/entry-passes/me/:code/qr.svg | Cliente | entrypass.routes.js |
| GET | /api/entry-passes/me/:code/ticket.pdf | Cliente | entrypass.routes.js |
| POST | /api/entry-passes/generate | Admin | entrypass.routes.js |
| PATCH | /api/entry-passes/:code/qr-url | Admin | entrypass.routes.js |
| GET | /api/entry-passes/by-purchase/:purchaseId | Cliente o admin | entrypass.routes.js |
| GET | /api/entry-passes/by-purchase/:purchaseId/tickets.pdf | Cliente o admin | entrypass.routes.js |
| GET | /api/entry-passes/:code/qr.svg | Sin middleware | entrypass.routes.js |
| GET | /api/entry-passes/:code/ticket.pdf | Cliente o admin | entrypass.routes.js |
| GET | /api/entry-passes/:code/status | Admin | entrypass.routes.js |
| POST | /api/entry-passes/:code/redeem | Admin | entrypass.routes.js |
| POST | /api/subscriptions | Cliente o admin | subscription.routes.js |
| GET | /api/subscriptions/client/:id/active | Cliente o admin | subscription.routes.js |
| GET | /api/subscriptions/client/:id | Cliente o admin | subscription.routes.js |
| GET | /api/subscriptions | Admin | subscription.routes.js |
| GET | /api/subscriptions/active-clients | Admin | subscription.routes.js |
| GET | /api/subscriptions/pending-clients | Admin | subscription.routes.js |
| POST | /api/subscriptions/:id/validate-payment | Admin | subscription.routes.js |
| GET | /api/subscriptions/canceled | Admin | subscription.routes.js |
| PUT | /api/subscriptions/:id | Cliente o admin | subscription.routes.js |
| DELETE | /api/subscriptions/:id | Cliente o admin | subscription.routes.js |
| POST | /api/subscriptions/:id/cancel | Cliente o admin | subscription.routes.js |
| POST | /api/subscriptions/:id/renew | Cliente o admin | subscription.routes.js |
| POST | /api/campaign/start | Sin middleware | campaign.routes.js |
| GET | /api/campaign/progress | Sin middleware | campaign.routes.js |
| POST | /api/campaign/pause | Sin middleware | campaign.routes.js |
| POST | /api/campaign/resume | Sin middleware | campaign.routes.js |
| POST | /api/campaign/cancel | Sin middleware | campaign.routes.js |
| POST | /api/notification/paycap | Clave API | paymentNotification.routes.js |
| GET | /api/notification/event/:event_id | Admin | paymentNotification.routes.js |
| GET | /api/notification/pending | Admin | paymentNotification.routes.js |
