all: compile

compile: pcat-at

pcat-at: pcat-at.c
	$(CC) $(CFLAGS) $(LDFLAGS) -O2 -Wall -o $@ $<

clean:
	rm -f pcat-at

install: pcat-at
	mkdir -p $(DESTDIR)/usr/bin
	install -m 0755 pcat-at $(DESTDIR)/usr/bin/pcat-at
