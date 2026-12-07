namespace MediaBrowser.Media;

public static class MediaDeleteExtensions
{
    /// <summary>
    /// Deletes the media record (and, for a parent media, its chapter records) and returns the files that belong to them:
    /// the NFO and thumbnails of each record, and the media file itself for a parent media.
    /// The files are not touched; move them with <see cref="MoveToDeletedDirectory"/> once the delete is committed.
    /// </summary>
    public static async Task<IReadOnlyList<string>> DeleteMediaRecords(this MediaDbContext context, MediaConfig mediaConfig,
        MediaEntity media, CancellationToken cancellationToken = default)
    {
        var ids = new List<Guid> {media.Id};
        var files = GetFiles(mediaConfig, media).ToList();

        if (media.ParentId == null)
        {
            files.Add(mediaConfig.MediaFileLocation(media));

            foreach (var chapter in await context.Media.AsNoTracking().Where(m => m.ParentId == media.Id).ToListAsync(cancellationToken))
            {
                ids.Add(chapter.Id);
                files.AddRange(GetFiles(mediaConfig, chapter));
            }
        }

        await context.MediaJoined.Where(m => ids.Contains(m.Id)).ExecuteDeleteAsync(cancellationToken);

        return files;
    }

    static IEnumerable<string> GetFiles(MediaConfig mediaConfig, MediaEntity media)
    {
        yield return mediaConfig.MediaFileLocation(media, ".nfo");
        if (!media.IsImage())
        {
            yield return mediaConfig.MediaFileLocation(media, ".jpg");
            yield return mediaConfig.MediaFileLocation(media, "-fanart.jpg");
        }
    }

    /// <summary>
    /// "Safe delete": moves the existing files into the deleted directory instead of removing them.
    /// </summary>
    public static void MoveToDeletedDirectory(this MediaConfig mediaConfig, IEnumerable<string> files)
    {
        foreach (var file in files.Where(File.Exists))
        {
            File.Move(file, Path.Combine(mediaConfig.DeletedDirectory, Path.GetFileName(file)));
        }
    }
}
