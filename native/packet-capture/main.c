// Built-in packet capture helper for Device Operate.
//
// This process uses libpcap for the privileged BPF boundary and for
// pcap/pcapng file iteration. Protocol dissection, filtering, statistics and
// export are implemented by the application in JavaScript. It deliberately
// has no dependency on Wireshark, tshark, dumpcap, or tcpdump.

#include <errno.h>
#include <getopt.h>
#include <inttypes.h>
#include <pcap/pcap.h>
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <time.h>
#include <unistd.h>

static volatile sig_atomic_t stop_requested = 0;

static void handle_signal(int signal_number) {
    (void)signal_number;
    stop_requested = 1;
}

static void print_json_string(const char *value) {
    if (!value) {
        fputs("null", stdout);
        return;
    }
    fputc('"', stdout);
    for (const unsigned char *cursor = (const unsigned char *)value; *cursor; cursor++) {
        switch (*cursor) {
            case '"': fputs("\\\"", stdout); break;
            case '\\': fputs("\\\\", stdout); break;
            case '\b': fputs("\\b", stdout); break;
            case '\f': fputs("\\f", stdout); break;
            case '\n': fputs("\\n", stdout); break;
            case '\r': fputs("\\r", stdout); break;
            case '\t': fputs("\\t", stdout); break;
            default:
                if (*cursor < 0x20) fprintf(stdout, "\\u%04x", *cursor);
                else fputc(*cursor, stdout);
        }
    }
    fputc('"', stdout);
}

static void print_error_json(const char *message) {
    fputs("{\"type\":\"error\",\"message\":", stdout);
    print_json_string(message);
    fputs("}\n", stdout);
    fflush(stdout);
}

static char *base64_encode(const unsigned char *data, size_t length) {
    static const char alphabet[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    size_t output_length = 4 * ((length + 2) / 3);
    char *output = malloc(output_length + 1);
    if (!output) return NULL;
    size_t out = 0;
    for (size_t i = 0; i < length;) {
        uint32_t value = 0;
        int remaining = (int)(length - i);
        int bytes = remaining >= 3 ? 3 : remaining;
        value |= (uint32_t)data[i] << 16;
        if (bytes > 1) value |= (uint32_t)data[i + 1] << 8;
        if (bytes > 2) value |= (uint32_t)data[i + 2];
        output[out++] = alphabet[(value >> 18) & 0x3f];
        output[out++] = alphabet[(value >> 12) & 0x3f];
        output[out++] = bytes > 1 ? alphabet[(value >> 6) & 0x3f] : '=';
        output[out++] = bytes > 2 ? alphabet[value & 0x3f] : '=';
        i += (size_t)bytes;
    }
    output[out] = '\0';
    return output;
}

static int command_interfaces(void) {
    char errbuf[PCAP_ERRBUF_SIZE] = {0};
    pcap_if_t *devices = NULL;
    if (pcap_findalldevs(&devices, errbuf) != 0) {
        print_error_json(errbuf[0] ? errbuf : "pcap_findalldevs failed");
        return 2;
    }
    int index = 0;
    for (pcap_if_t *device = devices; device; device = device->next) {
        index += 1;
        fputs("{\"type\":\"interface\",\"id\":", stdout);
        printf("%d", index);
        fputs(",\"name\":", stdout);
        print_json_string(device->name);
        fputs(",\"description\":", stdout);
        print_json_string(device->description ? device->description : device->name);
        printf(",\"loopback\":%s,\"up\":%s,\"running\":%s,\"wireless\":%s,\"flags\":%u}\n",
               (device->flags & PCAP_IF_LOOPBACK) ? "true" : "false",
               (device->flags & PCAP_IF_UP) ? "true" : "false",
               (device->flags & PCAP_IF_RUNNING) ? "true" : "false",
               (device->flags & PCAP_IF_WIRELESS) ? "true" : "false",
               device->flags);
    }
    fputs("{\"type\":\"complete\",\"count\":", stdout);
    printf("%d}\n", index);
    pcap_freealldevs(devices);
    return 0;
}

static int apply_filter(pcap_t *handle, const char *filter) {
    if (!filter || !*filter) return 0;
    struct bpf_program program;
    if (pcap_compile(handle, &program, filter, 1, PCAP_NETMASK_UNKNOWN) != 0) {
        char buffer[2048];
        snprintf(buffer, sizeof(buffer), "filter compile failed: %s", pcap_geterr(handle));
        print_error_json(buffer);
        return 2;
    }
    if (pcap_setfilter(handle, &program) != 0) {
        char buffer[2048];
        snprintf(buffer, sizeof(buffer), "filter install failed: %s", pcap_geterr(handle));
        pcap_freecode(&program);
        print_error_json(buffer);
        return 2;
    }
    pcap_freecode(&program);
    return 0;
}

static int command_capture(const char *interface_name, const char *output_path,
                           const char *filter, int duration_seconds, int max_packets,
                           int snaplen, int promisc) {
    char errbuf[PCAP_ERRBUF_SIZE] = {0};
    pcap_t *handle = pcap_create(interface_name, errbuf);
    if (!handle) {
        print_error_json(errbuf[0] ? errbuf : "pcap_create failed");
        return 2;
    }
    pcap_set_snaplen(handle, snaplen);
    pcap_set_promisc(handle, promisc);
    pcap_set_timeout(handle, 100);
    pcap_set_buffer_size(handle, 4 * 1024 * 1024);
#ifdef PCAP_TSTAMP_PRECISION_MICRO
    pcap_set_tstamp_precision(handle, PCAP_TSTAMP_PRECISION_MICRO);
#endif
    int status = pcap_activate(handle);
    if (status < 0) {
        char buffer[2048];
        snprintf(buffer, sizeof(buffer), "capture activate failed: %s", pcap_geterr(handle));
        print_error_json(buffer);
        pcap_close(handle);
        return 2;
    }
    if (apply_filter(handle, filter) != 0) {
        pcap_close(handle);
        return 2;
    }
    pcap_dumper_t *dumper = pcap_dump_open(handle, output_path);
    if (!dumper) {
        char buffer[2048];
        snprintf(buffer, sizeof(buffer), "cannot create capture file: %s", pcap_geterr(handle));
        print_error_json(buffer);
        pcap_close(handle);
        return 2;
    }

    signal(SIGINT, handle_signal);
    signal(SIGTERM, handle_signal);
    fputs("{\"type\":\"started\",\"interface\":", stdout);
    print_json_string(interface_name);
    fputs(",\"output\":", stdout);
    print_json_string(output_path);
    fputs("}\n", stdout);
    fflush(stdout);

    struct timespec started;
    clock_gettime(CLOCK_MONOTONIC, &started);
    int captured = 0;
    int inspected = 0;
    int exit_code = 0;
    while (!stop_requested) {
        if (max_packets > 0 && captured >= max_packets) break;
        struct timespec current;
        clock_gettime(CLOCK_MONOTONIC, &current);
        double elapsed = (double)(current.tv_sec - started.tv_sec)
            + (double)(current.tv_nsec - started.tv_nsec) / 1000000000.0;
        if (duration_seconds > 0 && elapsed >= duration_seconds) break;

        struct pcap_pkthdr *header = NULL;
        const u_char *data = NULL;
        int next = pcap_next_ex(handle, &header, &data);
        if (next == 1) {
            pcap_dump((u_char *)dumper, header, data);
            captured += 1;
            inspected += 1;
            if ((captured % 32) == 0) {
                pcap_dump_flush(dumper);
                fprintf(stdout, "{\"type\":\"progress\",\"packets\":%d,\"elapsed\":%.3f}\n", captured, elapsed);
                fflush(stdout);
            }
            continue;
        }
        if (next == 0) continue;
        if (next == -2) break;
        if (next == -1) {
            char buffer[2048];
            snprintf(buffer, sizeof(buffer), "capture read failed: %s", pcap_geterr(handle));
            print_error_json(buffer);
            exit_code = 2;
            break;
        }
    }
    pcap_dump_flush(dumper);
    pcap_dump_close(dumper);
    struct pcap_stat statistics;
    memset(&statistics, 0, sizeof(statistics));
    pcap_stats(handle, &statistics);
    pcap_close(handle);

    struct stat file_stat;
    long long file_bytes = 0;
    if (stat(output_path, &file_stat) == 0) file_bytes = (long long)file_stat.st_size;
    printf("{\"type\":\"completed\",\"packets\":%d,\"inspected\":%d,\"bytes\":%lld,\"received\":%u,\"dropped\":%u,\"exitCode\":%d}\n",
           captured, inspected, file_bytes, statistics.ps_recv, statistics.ps_drop, exit_code);
    fflush(stdout);
    return exit_code;
}

static int command_read(const char *input_path, const char *filter, int max_packets, int offset) {
    char errbuf[PCAP_ERRBUF_SIZE] = {0};
    pcap_t *handle = pcap_open_offline(input_path, errbuf);
    if (!handle) {
        print_error_json(errbuf[0] ? errbuf : "pcap_open_offline failed");
        return 2;
    }
    int datalink = pcap_datalink(handle);
    printf("{\"type\":\"meta\",\"datalink\":%d,\"linktypeName\":", datalink);
    print_json_string(pcap_datalink_val_to_name(datalink));
    fputs("}\n", stdout);
    if (apply_filter(handle, filter) != 0) {
        pcap_close(handle);
        return 2;
    }
    int matched = 0;
    int emitted = 0;
    struct pcap_pkthdr *header = NULL;
    const u_char *data = NULL;
    while (pcap_next_ex(handle, &header, &data) == 1) {
        if (matched++ < offset) continue;
        if (max_packets > 0 && emitted >= max_packets) break;
        char *encoded = base64_encode(data, header->caplen);
        if (!encoded) {
            print_error_json("out of memory");
            pcap_close(handle);
            return 2;
        }
        printf("{\"type\":\"packet\",\"index\":%d,\"tsSec\":%lld,\"tsUsec\":%ld,\"capturedLength\":%u,\"length\":%u,\"data\":\"%s\"}\n",
               matched, (long long)header->ts.tv_sec, (long)header->ts.tv_usec,
               header->caplen, header->len, encoded);
        free(encoded);
        emitted += 1;
    }
    printf("{\"type\":\"complete\",\"count\":%d,\"offset\":%d}\n", emitted, offset);
    pcap_close(handle);
    return 0;
}

static int command_merge(const char *output_path, char **inputs, int input_count) {
    if (input_count < 2) {
        print_error_json("merge requires at least two input files");
        return 2;
    }
    char errbuf[PCAP_ERRBUF_SIZE] = {0};
    pcap_t *first = pcap_open_offline(inputs[0], errbuf);
    if (!first) {
        print_error_json(errbuf[0] ? errbuf : "cannot open first input");
        return 2;
    }
    int datalink = pcap_datalink(first);
    int snaplen = 262144;
    pcap_close(first);
    pcap_t *dead = pcap_open_dead(datalink, snaplen);
    if (!dead) {
        print_error_json("cannot create pcap writer");
        return 2;
    }
    pcap_dumper_t *dumper = pcap_dump_open(dead, output_path);
    if (!dumper) {
        print_error_json(pcap_geterr(dead));
        pcap_close(dead);
        return 2;
    }
    int total = 0;
    for (int i = 0; i < input_count; i++) {
        pcap_t *handle = pcap_open_offline(inputs[i], errbuf);
        if (!handle) {
            print_error_json(errbuf[0] ? errbuf : "cannot open input");
            pcap_dump_close(dumper);
            pcap_close(dead);
            return 2;
        }
        if (pcap_datalink(handle) != datalink) {
            print_error_json("all inputs must use the same link type");
            pcap_close(handle);
            pcap_dump_close(dumper);
            pcap_close(dead);
            return 2;
        }
        struct pcap_pkthdr *header = NULL;
        const u_char *data = NULL;
        while (pcap_next_ex(handle, &header, &data) == 1) {
            pcap_dump((u_char *)dumper, header, data);
            total += 1;
        }
        pcap_close(handle);
    }
    pcap_dump_flush(dumper);
    pcap_dump_close(dumper);
    pcap_close(dead);
    printf("{\"type\":\"completed\",\"packets\":%d,\"output\":", total);
    print_json_string(output_path);
    fputs("}\n", stdout);
    return 0;
}

static void usage(const char *program) {
    fprintf(stderr,
        "usage:\n"
        "  %s interfaces\n"
        "  %s capture --interface NAME --output FILE [--filter BPF] [--duration SECONDS] [--max-packets N] [--snaplen N] [--promisc 0|1]\n"
        "  %s read --input FILE [--filter BPF] [--max-packets N] [--offset N]\n"
        "  %s merge --output FILE --input FILE --input FILE [...]\n",
        program, program, program, program);
}

int main(int argc, char **argv) {
    if (argc < 2) {
        usage(argv[0]);
        return 1;
    }
    if (strcmp(argv[1], "interfaces") == 0) return command_interfaces();
    if (strcmp(argv[1], "capture") == 0) {
        const char *interface_name = NULL;
        const char *output_path = NULL;
        const char *filter = NULL;
        int duration_seconds = 60;
        int max_packets = 1000;
        int snaplen = 262144;
        int promisc = 1;
        static struct option options[] = {
            {"interface", required_argument, NULL, 'i'},
            {"output", required_argument, NULL, 'o'},
            {"filter", required_argument, NULL, 'f'},
            {"duration", required_argument, NULL, 'd'},
            {"max-packets", required_argument, NULL, 'n'},
            {"snaplen", required_argument, NULL, 's'},
            {"promisc", required_argument, NULL, 'p'},
            {NULL, 0, NULL, 0}
        };
        optind = 2;
        int option;
        while ((option = getopt_long(argc, argv, "", options, NULL)) != -1) {
            switch (option) {
                case 'i': interface_name = optarg; break;
                case 'o': output_path = optarg; break;
                case 'f': filter = optarg; break;
                case 'd': duration_seconds = atoi(optarg); break;
                case 'n': max_packets = atoi(optarg); break;
                case 's': snaplen = atoi(optarg); break;
                case 'p': promisc = atoi(optarg) ? 1 : 0; break;
                default: usage(argv[0]); return 1;
            }
        }
        if (!interface_name || !output_path) {
            usage(argv[0]);
            return 1;
        }
        return command_capture(interface_name, output_path, filter, duration_seconds, max_packets, snaplen, promisc);
    }
    if (strcmp(argv[1], "read") == 0) {
        const char *input_path = NULL;
        const char *filter = NULL;
        int max_packets = 0;
        int offset = 0;
        static struct option options[] = {
            {"input", required_argument, NULL, 'i'},
            {"filter", required_argument, NULL, 'f'},
            {"max-packets", required_argument, NULL, 'n'},
            {"offset", required_argument, NULL, 'o'},
            {NULL, 0, NULL, 0}
        };
        optind = 2;
        int option;
        while ((option = getopt_long(argc, argv, "", options, NULL)) != -1) {
            switch (option) {
                case 'i': input_path = optarg; break;
                case 'f': filter = optarg; break;
                case 'n': max_packets = atoi(optarg); break;
                case 'o': offset = atoi(optarg); break;
                default: usage(argv[0]); return 1;
            }
        }
        if (!input_path) {
            usage(argv[0]);
            return 1;
        }
        return command_read(input_path, filter, max_packets, offset);
    }
    if (strcmp(argv[1], "merge") == 0) {
        const char *output_path = NULL;
        char **inputs = calloc((size_t)argc, sizeof(char *));
        int input_count = 0;
        static struct option options[] = {
            {"output", required_argument, NULL, 'o'},
            {"input", required_argument, NULL, 'i'},
            {NULL, 0, NULL, 0}
        };
        optind = 2;
        int option;
        while ((option = getopt_long(argc, argv, "", options, NULL)) != -1) {
            switch (option) {
                case 'o': output_path = optarg; break;
                case 'i': inputs[input_count++] = optarg; break;
                default: usage(argv[0]); free(inputs); return 1;
            }
        }
        if (!output_path) {
            usage(argv[0]);
            free(inputs);
            return 1;
        }
        int result = command_merge(output_path, inputs, input_count);
        free(inputs);
        return result;
    }
    usage(argv[0]);
    return 1;
}
