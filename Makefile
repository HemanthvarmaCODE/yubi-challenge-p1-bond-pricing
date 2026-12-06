.PHONY: run test server build

run:
	docker build -t yubi-bond-engine .
	docker run --rm yubi-bond-engine

test:
	npm test

server:
	npm run build:ui && npm start

build:
	docker build -t yubi-bond-engine .
