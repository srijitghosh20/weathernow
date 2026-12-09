/**
 * Optional runtime configuration for WeatherNow.
 *
 * Default '/api/weather' works automatically when CloudFront routes /api/*
 * to API Gateway on the same custom domain.
 *
 * If you host only static files on CloudFront/S3 and call API Gateway directly,
 * replace '/api/weather' below with your API Gateway invoke URL, for example:
 *   apiUrl: 'https://abc123def.execute-api.ap-south-1.amazonaws.com/api/weather'
 */
window.WEATHERNOW_CONFIG = {
  apiUrl: '/api/weather',
};
