FROM nginx:alpine

# The config is a template: the official image's entrypoint runs `envsubst` over
# /etc/nginx/templates/*.template at container start and writes the result into
# /etc/nginx/conf.d/. Both origins below are config rather than literals because
# dev and pro differ and this image is one tag for both (#1083); the value here
# is the dev default, so a container started with no environment behaves
# exactly as this app did before the webhook relay existed.
#
# CORDEL_FITNESS_API_URL is the address *this container* reaches the API at, for
# the browser-facing proxies and for the webhook relay alike (one variable, the
# same one the admin and member apps read). Give it no trailing slash. The
# default is the API's public hostname, which #1087 restricts to corfront at
# corback.
ENV CORDEL_FITNESS_API_URL=https://api.vdicube.com

COPY templates/default.conf.template /etc/nginx/templates/default.conf.template
COPY checkout.html error.html /usr/share/nginx/html/
COPY css /usr/share/nginx/html/css
COPY js /usr/share/nginx/html/js
EXPOSE 80
