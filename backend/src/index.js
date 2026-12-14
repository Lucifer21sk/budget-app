import { Hono } from 'hono';

const app = new Hono();

// Basic API health check
app.get('/api/health', (c) => {
    return c.json({
        status: 'ok',
        message: 'Budget App API is running!'
    });
});

// Test database connection
app.get('/api/db-test', async (c) => {
    try {
        const result = await c.env.DB.prepare(
            'SELECT 1 AS test'
        ).first();

        return c.json({
            status: 'ok',
            database: 'connected',
            result
        });
    } catch (error) {
        return c.json({
            status: 'error',
            message: error.message
        }, 500);
    }
});

export default app;