release:
	rm -f 2read.zip
	cd src && zip -r ../2read.zip . -x ".*"

icons:
	for s in 16 32 48 128; do rsvg-convert -w $$s -h $$s art/icon.svg -o src/icons/icon-$$s.png; done

lint:
	npx --yes web-ext@10.8.0 lint --source-dir src

.PHONY: release icons lint
