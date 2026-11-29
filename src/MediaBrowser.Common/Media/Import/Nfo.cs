namespace MediaBrowser.Media.Import;

public class Nfo(MediaConfig mediaConfig)
{
    static Nfo()
    {
        using var stream = typeof(Nfo).Assembly.GetManifestResourceStream("MediaBrowser.Media.Import.Nfo.xml");
        using var reader = new StreamReader(stream!, Encoding.UTF8);

        var template = reader.ReadToEnd();

        var handlebars = Handlebars.Create();
        handlebars.Configuration.FormatterProviders.Add(new RawJsonFormatter());
        _template = handlebars.Compile(template);
    }
    static readonly HandlebarsTemplate<object, string> _template;

    public async Task Save(MediaEntity mediaEntity, string fileLocation)
    {
        var json = JsonSerializer.Serialize(mediaEntity);

        using var document = JsonDocument.Parse(json);

        var contents = _template(ToTemplateModel(document.RootElement));

        if (File.Exists(fileLocation))
        {
            File.Delete(fileLocation);
        }

        await File.WriteAllTextAsync(fileLocation, contents);
    }

    /// <summary>
    /// Converts a <see cref="JsonElement"/> into plain dictionaries/lists/strings so the
    /// Handlebars template binds to the JSON (camelCase) property names. Objects and arrays
    /// render as their raw JSON when output directly (e.g. <c>{{ffprobe}}</c>).
    /// </summary>
    static object? ToTemplateModel(JsonElement element) => element.ValueKind switch
    {
        JsonValueKind.Object => new JsonObjectModel(element),
        JsonValueKind.Array => new JsonArrayModel(element),
        JsonValueKind.String => element.GetString(),
        JsonValueKind.Number => element.GetRawText(),
        JsonValueKind.True => "true",
        JsonValueKind.False => "false",
        _ => null,
    };

    /// <summary>Writes <see cref="JsonObjectModel"/>/<see cref="JsonArrayModel"/> values as their raw JSON.</summary>
    sealed class RawJsonFormatter : IFormatterProvider, IFormatter
    {
        public bool TryCreateFormatter(Type type, out IFormatter formatter)
        {
            formatter = this;
            return type == typeof(JsonObjectModel) || type == typeof(JsonArrayModel);
        }

        public void Format<T>(T value, in EncodedTextWriter writer) => writer.Write(value?.ToString());
    }

    class JsonObjectModel(JsonElement element)
        : Dictionary<string, object?>(element.EnumerateObject().Select(p => KeyValuePair.Create(p.Name, ToTemplateModel(p.Value))))
    {
        readonly string _raw = element.GetRawText();
        public override string ToString() => _raw;
    }

    class JsonArrayModel(JsonElement element) : List<object?>(element.EnumerateArray().Select(ToTemplateModel))
    {
        readonly string _raw = element.GetRawText();
        public override string ToString() => _raw;
    }

    public MediaEntity Read(string rawXml)
    {
        var xmlDoc = new XmlDocument();
        xmlDoc.LoadXml(rawXml);

        if (!Guid.TryParse(xmlDoc.SelectSingleNode("//id")?.InnerText, out var mediaId))
        {
            throw new ParseNfoException(1, "Invalid or missing media ID");
        }

        var parentId = Guid.TryParse(xmlDoc.SelectSingleNode("//parentId")?.InnerText, out var parentIdValue) ? parentIdValue : (Guid?)null;

        var hash = xmlDoc.SelectSingleNode("//md5")?.InnerText;
        if (string.IsNullOrWhiteSpace(hash) || hash.Length != 32)
        {
            throw new ParseNfoException(2, "Invalid or missing hash");
        }

        var mime = xmlDoc.SelectSingleNode("//mime")?.InnerText;

        if (!mediaConfig.TryToGetExtensionFromMime(mime, out var extension))
        {
            throw new ParseNfoException(3, "Invalid or missing mime type");
        }

        var fileInfo = new FileInfo(Path.Combine(mediaConfig.MediaDirectory, $"{hash}.{extension}"));
        if (!fileInfo.Exists)
        {
            throw new ParseNfoException(4, "File not found");
        }

        FfprobeResponse ffprobeResponse;
        try
        {
            var json = Guard.Against.NullOrEmpty(xmlDoc.SelectSingleNode("//ffprobe")?.InnerText);

            ffprobeResponse = Guard.Against.Null(JsonSerializer.Deserialize<FfprobeResponse>(json));
        }
        catch (Exception error)
        {
            throw new ParseNfoException(5, "Error getting reading ffprobe info.", error);
        }

        var request = new ImportMediaRequest
        {
            Title = xmlDoc.SelectSingleNode("//title")?.InnerText ?? string.Empty,
            OriginalTitle = xmlDoc.SelectSingleNode("//originaltitle")?.InnerText  ?? string.Empty,
            Description = xmlDoc.SelectSingleNode("//description")?.InnerText  ?? string.Empty,
            Rating = double.TryParse(xmlDoc.SelectSingleNode("//rating")?.InnerText ?? string.Empty, out var rating)
                ? rating
                : null,
            UserStarRating = int.TryParse(xmlDoc.SelectSingleNode("//userStarRating")?.InnerText, out var userStarRating)
                ? userStarRating
                : null,
            Cast = xmlDoc.SelectNodes("//cast/name")?.Cast<XmlNode>()
                .Select(x => x.InnerText).Distinct().ToList() ?? [],
            Directors = xmlDoc.SelectNodes("//directors/name")?.Cast<XmlNode>()
                .Select(x => x.InnerText).Distinct().ToList() ?? [],
            Genres = xmlDoc.SelectNodes("//genres/name")?.Cast<XmlNode>()
                .Select(x => x.InnerText).Distinct().ToList() ?? [],
            Producers = xmlDoc.SelectNodes("//producers/name")?.Cast<XmlNode>()
                .Select(x => x.InnerText).Distinct().ToList() ?? [],
            Writers = xmlDoc.SelectNodes("//writers/name")?.Cast<XmlNode>()
                .Select(x => x.InnerText).Distinct().ToList() ?? [],
            Thumbnail = double.TryParse(xmlDoc.SelectSingleNode("//thumbnail")?.InnerText ?? string.Empty, out var thumbnail)
                ? thumbnail
                : 0
        };

        var media = MediaEntity.Create(
            mediaId: mediaId, parentId: parentId,
            fileInfo: fileInfo,
            ffprobe: ffprobeResponse,
            request: request,
            hash: hash, mime: mime!,
            cast: request.Cast,
            directors: request.Directors,
            genres: request.Genres,
            producers: request.Producers,
            writers: request.Writers,
            thumbnail: request.Thumbnail,
            height: int.TryParse(xmlDoc.SelectSingleNode("//height")?.InnerText ?? string.Empty, out var height) ? height : null,
            width: int.TryParse(xmlDoc.SelectSingleNode("//width")?.InnerText ?? string.Empty, out var width) ? width : null,
            ctimeMs: long.TryParse(xmlDoc.SelectSingleNode("//ctime")?.InnerText ?? string.Empty, out var ctimeMs) ? ctimeMs : null,
            mtimeMs: long.TryParse(xmlDoc.SelectSingleNode("//mtimeMs")?.InnerText ?? string.Empty, out var mtimeMs) ? mtimeMs : null,
            start: double.TryParse(xmlDoc.SelectSingleNode("//start")?.InnerText ?? string.Empty, out var start) ? start : null);

        return media;
    }
}

[ExcludeFromCodeCoverage(Justification = "POCO")]
public class ParseNfoException : Exception
{
    public ParseNfoException(int errorCode, string message) : base(message) => ErrorCode = errorCode;

    public ParseNfoException(int errorCode, string message, Exception innerException) : base(message, innerException) => ErrorCode = errorCode;

    public int ErrorCode { get; }
}