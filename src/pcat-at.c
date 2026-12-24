#include <errno.h>
#include <fcntl.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/select.h>
#include <termios.h>
#include <time.h>
#include <unistd.h>

static int64_t monotonic_ms(void) {
	struct timespec ts;
	if (clock_gettime(CLOCK_MONOTONIC, &ts) == 0) {
		return (int64_t)ts.tv_sec * 1000LL + (int64_t)(ts.tv_nsec / 1000000LL);
	}
	return 0;
}

static int is_final_response(const char *buf) {
	const char *p;
	if (strstr(buf, "\r\nOK\r\n") || strncmp(buf, "OK\r\n", 4) == 0)
		return 1;
	if (strstr(buf, "\r\nERROR\r\n") || strncmp(buf, "ERROR\r\n", 7) == 0)
		return 1;
	if ((p = strstr(buf, "+CME ERROR:")) != NULL && strstr(p, "\r\n") != NULL)
		return 1;
	if ((p = strstr(buf, "+CMS ERROR:")) != NULL && strstr(p, "\r\n") != NULL)
		return 1;
	return 0;
}

int main(int argc, char **argv) {
	const char *dev = "/dev/ttyUSB2";
	const char *cmd = "AT";
	int timeout_ms = 2500;
	const char *sms_body = NULL;

	if (argc >= 2) dev = argv[1];
	if (argc >= 3) cmd = argv[2];
	if (argc >= 4) timeout_ms = atoi(argv[3]);
	if (timeout_ms <= 0) timeout_ms = 2500;
	if (argc >= 5) sms_body = argv[4];

	int fd = open(dev, O_RDWR | O_NOCTTY | O_NONBLOCK);
	if (fd < 0) {
		fprintf(stderr, "open %s failed: %s\n", dev, strerror(errno));
		return 1;
	}

	struct termios tio;
	memset(&tio, 0, sizeof(tio));
	tcgetattr(fd, &tio);
	cfmakeraw(&tio);
	cfsetispeed(&tio, B115200);
	cfsetospeed(&tio, B115200);
	tio.c_cflag |= (CLOCAL | CREAD);
	tcsetattr(fd, TCSANOW, &tio);
	tcflush(fd, TCIOFLUSH);

	char wbuf[1024];
	int wlen = snprintf(wbuf, sizeof(wbuf), "%s\r", cmd);
	if (wlen > 0) {
		if (wlen >= (int)sizeof(wbuf)) wlen = (int)sizeof(wbuf) - 1;
		(void)write(fd, wbuf, wlen);
	}

	if (sms_body) {
		usleep(250000);
		(void)write(fd, sms_body, strlen(sms_body));
		char ctrlz = 0x1A;
		(void)write(fd, &ctrlz, 1);
	}

	char rbuf[32768];
	size_t total = 0;
	int64_t start_ms = monotonic_ms();
	int64_t deadline_ms = start_ms + (int64_t)timeout_ms;

	while (total < sizeof(rbuf) - 1) {
		int64_t now_ms = monotonic_ms();
		if (now_ms >= deadline_ms)
			break;
		int64_t rem_ms = deadline_ms - now_ms;
		if (rem_ms > 200) rem_ms = 200;

		fd_set rfds;
		FD_ZERO(&rfds);
		FD_SET(fd, &rfds);
		struct timeval tv;
		tv.tv_sec = (time_t)(rem_ms / 1000);
		tv.tv_usec = (suseconds_t)((rem_ms % 1000) * 1000);

		int r = select(fd + 1, &rfds, NULL, NULL, &tv);
		if (r > 0 && FD_ISSET(fd, &rfds)) {
			ssize_t n = read(fd, rbuf + total, sizeof(rbuf) - 1 - total);
			if (n > 0) {
				total += (size_t)n;
				rbuf[total] = '\0';
				if (is_final_response(rbuf))
					break;
			} else if (n == 0) {
				usleep(20000);
			}
		}
	}
	rbuf[total] = '\0';
	fwrite(rbuf, 1, total, stdout);
	close(fd);
	return 0;
}
