#define _GNU_SOURCE

#include <errno.h>
#include <stddef.h>
#include <ashmem.h>
#include <stdio.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/mman.h>
#include <unistd.h>

int main(void)
{
    const size_t expected_size = 4096;
    const char *name = "redroid-a16";
    int fd = memfd_create(name, MFD_ALLOW_SEALING);
    if (fd < 0) {
        perror("memfd_create");
        return 1;
    }

    /*
     * Android's libcutils sets a memfd region's name and size at creation
     * time. The compatibility ioctls are then used by code that receives
     * the fd and treats it as ashmem.
     */
    if (ftruncate(fd, expected_size) < 0) {
        perror("ftruncate");
        return 2;
    }

    char ioctl_name[ASHMEM_NAME_LEN] = {0};
    if (ioctl(fd, ASHMEM_GET_NAME, ioctl_name) < 0) {
        perror("ASHMEM_GET_NAME");
        return 3;
    }

    int size = ioctl(fd, ASHMEM_GET_SIZE, NULL);
    if (size < 0) {
        perror("ASHMEM_GET_SIZE");
        return 4;
    }
    if ((size_t)size != expected_size) {
        fprintf(stderr, "unexpected ashmem size: %d\n", size);
        return 5;
    }

    char *mapping = mmap(NULL, expected_size, PROT_READ | PROT_WRITE,
                         MAP_SHARED, fd, 0);
    if (mapping == MAP_FAILED) {
        perror("mmap");
        return 6;
    }

    strcpy(mapping, "ashmem-ioctl-ok");
    printf("name=%s ioctl_name=%s size=%d mapping=%s\n",
           name, ioctl_name, size, mapping);
    munmap(mapping, expected_size);
    close(fd);
    return 0;
}
