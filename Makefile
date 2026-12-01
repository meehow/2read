# Packs src as it is committed, so one commit gives the same file on any
# machine. TZ: the zip format stores local time.
release:
	@test -z "$$(git status --porcelain -- src)" || { echo "src has changes that are not committed. Commit them first."; exit 1; }
	TZ=UTC git -C src archive --format=zip -o ../2read.zip HEAD .

icons:
	for s in 16 32 48 128; do rsvg-convert -w $$s -h $$s art/icon.svg -o src/icons/icon-$$s.png; done

lint:
	npx --yes web-ext@10.8.0 lint --source-dir src

.PHONY: release icons lint
